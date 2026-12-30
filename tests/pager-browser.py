#!/usr/bin/env python3
"""Verify catalog paging in Studio and Classic with synthetic GET responses."""

import argparse
import json
import time
from collections import Counter
from contextlib import contextmanager
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import Error, expect, sync_playwright


ROOT = Path(__file__).resolve().parents[1]
SITE = "https://pages-fixture.invalid/MCBE-CBNoteBlock/"
API = "https://api.c.zero0.asia"
TOTAL_PAGES = 5
CORS = {"Access-Control-Allow-Origin": "*"}
LIST_PATHS = ("/api/songs", "/api/search")
PAGING_QUERY = {"page", "size", "sort", "order", "q", "sha256"}
API_PATHS = {"/api/health", "/api/random", "/api/announcements", *LIST_PATHS}
SETTLE_MS = 300
CACHE_DISPLAY_MS = 1500

BROWSER_OBSERVER = """
(() => {
    const queue = new Map();
    const idles = [];
    const fetches = [];
    let serial = 0;
    window.requestIdleCallback = function (callback) {
        const id = ++serial;
        queue.set(id, callback);
        idles.push({action: 'queued', id});
        return id;
    };
    window.cancelIdleCallback = function (id) {
        if (queue.delete(id)) idles.push({action: 'cancelled', id});
    };

    const fetch = window.fetch;
    window.fetch = function (input, options) {
        const path = new URL(typeof input === 'string' || input instanceof URL
            ? input : input.url, location.href);
        if (path.pathname !== '/api/songs' && path.pathname !== '/api/search') {
            return fetch.apply(this, arguments);
        }
        const list = document.getElementById('playlistList');
        const state = {
            path: path.pathname, query: Object.fromEntries(path.searchParams),
            priority: options?.priority || 'auto',
            visibleAtStart: list?.querySelector('.playlist-item')?.textContent.trim() || '',
            status: 'pending'
        };
        fetches.push(state);
        const response = fetch.apply(this, arguments);
        response.then(value => { state.status = value.status; }, error => {
            state.status = error.name;
        });
        return response;
    };

    window.pagerFixture = {
        fetches, idles,
        runIdle() {
            const [id, callback] = queue.entries().next().value || [];
            if (!callback) return false;
            queue.delete(id);
            idles.push({action: 'ran', id});
            callback({didTimeout: false, timeRemaining: () => 50});
            return true;
        }
    };
})();
"""


def until(page, predicate, message, seconds=6, *, idle=False):
    deadline = time.monotonic() + seconds
    while not predicate():
        if time.monotonic() >= deadline:
            raise AssertionError(message)
        if idle:
            page.evaluate("pagerFixture.runIdle()")
        page.wait_for_timeout(20)


def settle_idle(page):
    deadline = time.monotonic() + SETTLE_MS / 1000
    while time.monotonic() < deadline:
        page.evaluate("pagerFixture.runIdle()")
        page.wait_for_timeout(20)


def label(number, keyword="", sort="time", order="desc"):
    return f"Fixture {keyword or 'catalog'} {sort} {order} page {number}"


def response_page(number, keyword, sort, order, size):
    title = label(number, keyword, sort, order)
    track = {"id": number, "name": title, "sec": 5, "group": 1, "tempo": 20}
    fingerprint = f"page:{number}:{size}:{keyword}:{sort}:{order}"
    return dict(ok=True, items=[track], total=TOTAL_PAGES * size,
                totalPages=TOTAL_PAGES, sha256=fingerprint)


class Catalog:
    def __init__(self, entries):
        self.entries = entries
        self.calls = []
        self.blocked = []
        self.held = []
        self.should_hold = lambda _call: False
        self.should_fail = lambda _call: False
        self.attempts = Counter()
        self.started = time.monotonic()

    def __call__(self, route):
        request = route.request
        url = urlsplit(request.url)
        if request.method == "GET" and request.is_navigation_request() and url._replace(query="").geturl() in self.entries:
            return route.fulfill(
                content_type="text/html; charset=utf-8",
                body=self.entries[url._replace(query="").geturl()]
            )
        if (request.method != "GET" or request.post_data_buffer is not None
                or f"{url.scheme}://{url.netloc}" != API or url.path not in API_PATHS):
            self.blocked.append({"method": request.method, "host": url.netloc, "path": url.path})
            return route.abort()
        if url.path == "/api/health":
            return route.fulfill(json=dict(ok=True, count=60), headers=CORS)
        if url.path == "/api/random":
            return route.fulfill(json=dict(ok=True, data=[]), headers=CORS)
        if url.path == "/api/announcements":
            return route.fulfill(json=dict(ok=True, data=dict(items=[], total=0)), headers=CORS)

        q = parse_qs(url.query, keep_blank_values=True)
        assert set(q) <= PAGING_QUERY and all(len(value) == 1 for value in q.values()), q
        q = {key: values[0] for key, values in q.items()}
        number, size = int(q["page"]), int(q["size"])
        keyword = q.get("q", "")
        sort, order = q["sort"], q["order"]
        key = (number, keyword, sort, order, size)
        self.attempts[key] += 1
        call = dict(index=len(self.calls) + 1, time_ms=round((time.monotonic() - self.started) * 1000),
                    path=url.path, page=number, size=size, keyword=keyword, sort=sort,
                    order=order, attempt=self.attempts[key], validator=q.get("sha256"), state="arrived")
        self.calls.append(call)
        result = response_page(number, keyword, sort, order, size)
        if q.get("sha256") == result["sha256"]:
            result = {"ok": True, "unchanged": True}
        if self.should_fail(call):
            call["state"] = "network_error"
            return route.abort("internetdisconnected")
        if self.should_hold(call):
            call["state"] = "held"
            self.held.append((route, call, result))
            return
        self.send(route, call, result)

    def send(self, route, call, result):
        try:
            route.fulfill(json=result, headers=CORS)
            call["state"] = "served"
        except Error as error:
            # A newer page can cancel the held browser request before its old response arrives.
            if not any(text in str(error).lower() for text in (
                "already handled", "invalid interception", "aborted", "cancelled", "unknown request"
            )):
                raise
            call["state"] = "cancelled_before_response"

    def release(self):
        pending, self.held = self.held, []
        for route, call, result in pending:
            self.send(route, call, result)

    def find(self, page, *, query="", sort="time"):
        return [call for call in self.calls
                if call["page"] == page and call["keyword"] == query and call["sort"] == sort]


@contextmanager
def browser_page(browser, files, studio, evidence):
    context = browser.new_context(service_workers="block", locale="en-US",
                                  viewport={"width": 1440, "height": 1000})
    entries = {SITE: files[0], SITE + "classic/": files[1]}
    catalog = Catalog(entries)
    errors = []
    context.add_init_script(BROWSER_OBSERVER)
    context.route("**/*", catalog)
    page = context.new_page()
    page.set_default_timeout(6500)
    page.on("pageerror", lambda error: errors.append(str(error)))
    try:
        url = SITE if studio else SITE + "classic/"
        response = page.goto(url + "?notice=false")
        assert response and response.ok
        page.locator("#loadingOverlay").wait_for(state="hidden")
        yield page, catalog
        assert not errors, f"Page script errors: {errors}"
        assert not catalog.blocked, f"Unexpected network traffic: {catalog.blocked}"
    finally:
        evidence["network"] = catalog.calls
        evidence["blocked"] = catalog.blocked
        evidence["errors"] = errors
        try:
            evidence.update(page.evaluate("""() => ({fetches: globalThis.pagerFixture?.fetches || [],
                idles: globalThis.pagerFixture?.idles || []})"""))
        finally:
            context.close()


def open_list(page, studio):
    page.locator("#openLibrary" if studio else "#openPlaylistBtn").click()


def visible(page, number, keyword="", sort="time", order="desc", *, timeout=6500):
    expected = label(number, keyword, sort, order)
    expect(page.locator("#playlistList").get_by_text(expected, exact=True)).to_be_visible(timeout=timeout)
    return expected


def prefetch_trace(page):
    return page.evaluate("""() => pagerFixture.fetches
        .filter(request => request.priority === 'low')
        .map(request => ({page: Number(request.query.page), query: request.query.q || '',
            sort: request.query.sort, status: request.status, visibleAtStart: request.visibleAtStart}))""")


def verify_lookahead_and_cache(page, catalog, studio, evidence):
    catalog.should_hold = lambda call: call["page"] == 1
    open_list(page, studio)
    until(page, lambda: catalog.find(1), "No foreground page 1 request")
    settle_idle(page)
    assert [call["page"] for call in catalog.calls] == [1], "Prefetch started before the first list response"
    catalog.should_hold = lambda _call: False
    catalog.release()
    first_title = visible(page, 1)
    page.wait_for_function("pagerFixture.idles.some(event => event.action === 'queued')")
    assert [call["page"] for call in catalog.calls] == [1], "Prefetch bypassed the idle queue"

    until(page, lambda: len(catalog.find(3)) == 1, "Did not prefetch the following two pages", idle=True)
    page.wait_for_function("""() => pagerFixture.fetches.some(request =>
        request.query.page === '3' && request.priority === 'low' && request.status === 200)""")
    settle_idle(page)
    assert [call["page"] for call in catalog.calls] == [1, 2, 3]
    initial = prefetch_trace(page)
    assert [request["page"] for request in initial] == [2, 3]
    assert page.evaluate("pagerFixture.fetches[0].priority") != "low"
    assert all(first_title in request["visibleAtStart"] for request in initial)
    evidence["initial_prefetch"] = initial

    # Hold all foreground revalidation responses. A visible row proves cache rendering.
    catalog.should_hold = lambda call: call["page"] in (1, 2)
    navigation = []
    for button, number in (("#playlistNext", 2), ("#playlistPrev", 1)):
        start = time.monotonic()
        page.locator(button).click()
        title = visible(page, number, timeout=CACHE_DISPLAY_MS)
        navigation.append(dict(page=number, title=title,
                               elapsed_ms=round((time.monotonic() - start) * 1000)))
    evidence["navigation_during_blocked_revalidation"] = navigation
    catalog.should_hold = lambda _call: False
    catalog.release()

    page.locator("#playlistJump").fill(str(TOTAL_PAGES))
    page.locator("#playlistJumpBtn").click()
    evidence["last_page_title"] = visible(page, TOTAL_PAGES)
    expect(page.locator("#playlistNext")).to_be_disabled()
    settle_idle(page)
    assert all(call["page"] <= TOTAL_PAGES for call in catalog.calls)
    assert not any(request["page"] == TOTAL_PAGES + 1 for request in prefetch_trace(page))


def verify_search_and_sort_races(page, catalog, studio, evidence):
    catalog.should_hold = lambda call: (call["page"] == 2 and not call["keyword"]) or call["keyword"] == "earlier"
    open_list(page, studio)
    visible(page, 1)
    until(page, lambda: catalog.find(2), "The old catalog did not start prefetching", idle=True)
    assert catalog.find(2)[0]["state"] == "held"

    search = page.locator("#playlistSearch")
    search.fill("earlier")
    until(page, lambda: catalog.find(1, query="earlier"), "The first search did not start")
    page.locator("#apiSortField").select_option("name")
    until(page, lambda: catalog.find(1, query="earlier", sort="name"), "The sorted search did not start")
    search.fill("latest")
    evidence["new_visible_title"] = visible(page, 1, "latest", "name")
    current_request = catalog.find(1, query="latest", sort="name")[0]["index"]

    # Deliver all held responses after the newer search is already visible.
    catalog.should_hold = lambda _call: False
    catalog.release()
    until(page, lambda: catalog.find(3, query="latest", sort="name"),
          "Latest search did not prefetch under its own sort", idle=True)
    settle_idle(page)
    expect(search).to_have_value("latest")
    expect(page.locator("#apiSortField")).to_have_value("name")
    visible(page, 1, "latest", "name")
    assert all(call["keyword"] == "latest" and call["sort"] == "name"
               for call in catalog.calls if call["index"] >= current_request)
    assert [call["page"] for call in catalog.calls if call["index"] >= current_request] == [1, 2, 3]
    evidence["active_query_after_old_responses"] = {"q": "latest", "sort": "name", "page": 1}


def verify_foreground_joins_prefetch(page, catalog, studio, evidence):
    catalog.should_hold = lambda call: call["page"] == 2
    open_list(page, studio)
    visible(page, 1)
    until(page, lambda: catalog.find(2), "Did not start the request for page 2", idle=True)
    assert catalog.find(2)[0]["state"] == "held"
    settle_idle(page)
    assert [request["page"] for request in prefetch_trace(page)] == [2], "Lookahead requests were concurrent"

    page.locator("#playlistNext").click()
    # Keep the synthetic request pending long enough to detect a second fetch for the same page.
    settle_idle(page)
    assert len(catalog.find(2)) == 1, "Foreground navigation duplicated its in-flight prefetch"
    assert catalog.find(2)[0]["state"] == "held"
    catalog.should_hold = lambda _call: False
    catalog.release()
    evidence["shared_response_title"] = visible(page, 2)
    assert len(catalog.find(2)) == 1


def verify_failed_prefetch_and_retry(page, catalog, studio, evidence):
    catalog.should_fail = lambda call: call["page"] == 2 and call["attempt"] <= 2
    open_list(page, studio)
    title = visible(page, 1)
    until(page, lambda: catalog.find(2), "The failing prefetch did not run", idle=True)
    page.wait_for_function("""() => pagerFixture.fetches.some(request =>
        request.query.page === '2' && request.priority === 'low' && request.status !== 'pending')""")
    assert catalog.find(2)[0]["state"] == "network_error"
    expect(page.locator("#playlistList").get_by_text(title, exact=True)).to_be_visible()

    error = page.locator("#catalogState" if studio else ".toast.t-error")
    expect(error).to_be_hidden()
    page.locator("#playlistNext").click()
    until(page, lambda: len(catalog.find(2)) >= 2, "Foreground navigation did not retry page 2")
    expect(error).to_be_visible()
    message = error.inner_text()
    assert message.strip(), "Foreground failure did not display a message"
    if studio:
        page.locator("#catalogRetry").click()
    else:
        # Classic keeps the previous page and its next button for a retry.
        visible(page, 1)
        page.locator("#playlistNext").click()
    evidence["recovered_title"] = visible(page, 2)
    evidence["foreground_failure_message"] = message
    assert [call["state"] for call in catalog.find(2)[:3]] == ["network_error", "network_error", "served"]
    priorities = page.evaluate("""() => pagerFixture.fetches
        .filter(request => request.query.page === '2').map(request => request.priority)""")
    assert priorities[0] == "low" and all(value != "low" for value in priorities[1:3]), priorities


SCENARIOS = {
    "lookahead_cache_and_last_page": verify_lookahead_and_cache,
    "search_and_sort_races": verify_search_and_sort_races,
    "foreground_joins_prefetch": verify_foreground_joins_prefetch,
    "failed_prefetch_and_retry": verify_failed_prefetch_and_retry,
}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("site", type=Path, help="Directory with index.html and classic/index.html")
    parser.add_argument("--report", type=Path, default=ROOT / ".test-output/pager-browser.json")
    args = parser.parse_args()
    site = args.site.resolve(strict=True)
    files = [(site / name).read_bytes() for name in ("index.html", "classic/index.html")]
    report = dict(site=str(site), cases=[])
    try:
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(channel="chrome", headless=True, args=[
                "--mute-audio", "--disable-background-networking", "--host-resolver-rules=MAP * ~NOTFOUND"
            ])
            report["browser"] = browser.version
            try:
                for studio in (True, False):
                    for case, action in SCENARIOS.items():
                        entry = dict(ui="Studio" if studio else "Classic", case=case, passed=False)
                        report["cases"].append(entry)
                        try:
                            with browser_page(browser, files, studio, entry) as (page, catalog):
                                action(page, catalog, studio, entry)
                        except Exception as error:
                            entry["failure"] = str(error)
                            print(f"{entry['ui']}: {case} failed: {error}", flush=True)
                        else:
                            entry["passed"] = True
                            print(f"{entry['ui']}: {case} passed", flush=True)
            finally:
                browser.close()
    except Exception as error:
        report["error"] = str(error)
        raise
    finally:
        args.report.parent.mkdir(parents=True, exist_ok=True)
        args.report.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print(f"Browser report written to {args.report}", flush=True)
    if any(not case["passed"] for case in report["cases"]):
        raise SystemExit(1)


if __name__ == "__main__":
    main()
