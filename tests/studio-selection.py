#!/usr/bin/env python3
"""Exercise Studio with generated notes and intercepted API responses."""

import argparse
from contextlib import contextmanager
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import re
from struct import pack
from threading import Thread
from urllib.parse import urlsplit
import zlib

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[1]
API = "https://api.c.zero0.asia/"
CORS = {"Access-Control-Allow-Origin": "*"}
ROWS = [
    dict(id=101, name="Live pulse", sec=4, group=1),
    dict(id=102, name="Malformed pulse", sec=4, group=1),
    dict(id=103, name="Unavailable pulse", sec=4, group=1),
    dict(id=104, name="Delayed pulse", sec=4, group=1),
    dict(id=105, name="Recent pulse", sec=4, group=1),
    dict(id=106, name="Gesture pulse", sec=4, group=1),
]
TILE_ROOT = (
    "https://raw.githubusercontent.com/Mojang/bedrock-samples/"
    "8f675ac1018d3c170a8cc1027421275c7867ad2b/resource_pack/textures/blocks/"
)


def midi_pulse():
    track = bytes([0, 144, 69, 97, 30, 128, 69, 0, 0, 255, 47, 0])
    return b"MThd" + pack(">IHHH", 6, 0, 1, 10) + b"MTrk" + pack(">I", len(track)) + track


def cbnd_pulses(pitch):
    fields = [(20, 8), (0, 16), (0, 4), (pitch, 7)]
    fields += [(tick + 1, 16) for tick in range(0, 81, 8)]
    fields.append((65535, 16))
    bits = "".join(format(value, f"0{width}b") for value, width in fields)
    bits += "0" * ((-len(bits)) % 8)
    return int(bits, 2).to_bytes(len(bits) // 8, "big")


def flat_texture():
    def chunk(kind, data):
        return pack(">I", len(data)) + kind + data + pack(">I", zlib.crc32(kind + data))

    header = pack(">IIBBBBB", 16, 16, 8, 2, 0, 0, 0)
    pixels = zlib.compress((b"\x00" + b"\x40\x60\x50" * 16) * 16)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", pixels) + chunk(b"IEND", b"")


@contextmanager
def serve_review(directory):
    class Handler(SimpleHTTPRequestHandler):
        def do_GET(self):
            if urlsplit(self.path).path != "/":
                self.send_error(404)
                return
            super().do_GET()

        def log_message(self, *_args):
            pass

    handler = partial(Handler, directory=directory)
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
        worker = Thread(target=server.serve_forever, daemon=True)
        worker.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}/"
        finally:
            server.shutdown()
            worker.join()


class Scenario:
    def __init__(self, page, origin, product):
        self.page = page
        self.origin = origin
        self.product = product
        self.requests = []
        self.rejected = []
        self.errors = []
        self.held = {}
        self.downloads = []
        self.page.on("pageerror", lambda error: self.errors.append(str(error)))
        self.page.route("**/*", self.intercept)

    def intercept(self, route):
        request = route.request
        url = urlsplit(request.url)
        path = url.path
        base = f"{url.scheme}://{url.netloc}/"
        if request.method == "GET" and base == self.origin and path == "/" and request.is_navigation_request():
            route.continue_()
            return
        if request.method == "GET" and not request.post_data_buffer:
            if request.url.startswith(TILE_ROOT) and url.path.endswith(".png") and not url.query:
                route.fulfill(
                    body=flat_texture(),
                    content_type="image/png",
                    headers={"Access-Control-Allow-Origin": "*"},
                )
                return
            # Only the HTML navigation above can reach a server. Fulfill all API reads in memory.
            api = API if self.product else self.origin
            forbidden = {"cookie", "authorization"} if self.product else {"cookie", "referer", "authorization"}
            if base == api and request.resource_type == "fetch" and not forbidden & request.all_headers().keys():
                replies = {
                    "/api/health": dict(ok=True, count=len(ROWS)),
                    "/api/announcements": dict(ok=True, data=dict(total=0, items=[], subtitle="")),
                    "/api/songs": dict(ok=True, total=len(ROWS), totalPages=1, items=ROWS),
                    "/api/random": dict(ok=True, data=[dict(id=101, name="Live pulse")]),
                    "/api/song/101": dict(
                        ok=True,
                        data=dict(id=101, name="Live pulse", source="Studio fixture", sec=4, group=1),
                    ),
                }
                if self.product:
                    replies["/api/upload/quota"] = dict(ok=True, data=dict(
                        rights=dict(sourceMaxLen=200, sourceRequiredFor=[2, 4])))
                if path in replies:
                    self.requests.append(path)
                    route.fulfill(json=replies[path], headers=CORS)
                    return
                match = re.fullmatch(r"/api/download/(10[1-6])", path)
                if match and not url.query:
                    song = int(match[1])
                    self.requests.append(path)
                    self.downloads.append(song)
                    if song == 104:
                        self.held[song] = route
                        return
                    self.reply_score(route, song)
                    return
        self.rejected.append([request.method, base, path])
        route.abort()

    def reply_score(self, route, song):
        if song == 103:
            route.fulfill(status=503, json=dict(ok=False, error="fixture timeout"), headers=CORS)
            return
        data = b"\x14\x00\x00" if song == 102 else cbnd_pulses(song - 49)
        route.fulfill(body=data, content_type="application/octet-stream", headers=CORS)

    def setup(self):
        self.page.add_init_script("""(() => {
            localStorage.setItem('cbnd_online_textures', 'off');
            window.testScoreNetwork = {};
            window.testCsp = [];
            document.addEventListener('securitypolicyviolation', event =>
                window.testCsp.push(event.violatedDirective));
            window.testStartedNotes = 0;
            const start = AudioBufferSourceNode.prototype.start;
            AudioBufferSourceNode.prototype.start = function (...args) {
                start.apply(this, args);
                ++window.testStartedNotes;
            };
            const actualFetch = window.fetch.bind(window);
            // The delayed fixture models a response already received by a noncooperative transport.
            window.fetch = (input, init) => {
                const path = new URL(input instanceof Request ? input.url : input, location.href).pathname;
                if (!path.endsWith('/api/download/104')) return actualFetch(input, init);
                const state = window.testScoreNetwork[path] = {aborted: false, finished: false};
                init?.signal?.addEventListener('abort', () => { state.aborted = true; }, {once: true});
                return actualFetch(input, {...init, signal: undefined})
                    .then(response => {
                        const replay = response.clone();
                        replay.arrayBuffer().then(() => { state.finished = true; });
                        return response;
                    });
            };
        })()""")
        self.page.goto(self.origin + "?notice=false&lang=zh-CN")
        self.page.wait_for_function("() => apiOnline===true && !document.body.classList.contains('loading')")
        self.page.locator("#fileInput").set_input_files(
            {"name": "Original pulse.mid", "mimeType": "audio/midi", "buffer": midi_pulse()}
        )
        self.page.wait_for_function("() => currentFile?.name==='Original pulse' && currentNotes.length===1")
        self.open_library()

    def open_library(self):
        self.page.locator("#openLibrary").click()
        expect(self.page.locator("#library")).to_be_visible()
        expect(self.card(101)).to_be_visible()

    def card(self, song):
        return self.page.locator(f'#playlistList .playlist-item[data-song="{song}"]')

    def score(self):
        return self.page.evaluate("""() => ({
            name: currentFile?.name, origin: currentFileOrigin, id: currentSongId,
            notes: currentNotes.map(note => [note.tick, note.key]),
        })""")

    def wait_started(self, song):
        self.page.wait_for_function("""id => currentSongId===id && isPlaying &&
            previewCurrentTick>0 && window.testStartedNotes>0""", arg=str(song))
        expect(self.page.locator("#library")).to_be_hidden()
        score = self.score()
        assert score["origin"] == "online" and len(score["notes"]) == 11, score

    def wait_held(self):
        self.page.wait_for_function("() => !!window.testScoreNetwork['/api/download/104']")
        self.page.wait_for_function("() => document.querySelector('#songAction').textContent.includes('Delayed pulse')")
        expect(self.card(104)).to_have_attribute("aria-busy", "true")
        assert 104 in self.held

    def wait_abort(self):
        self.page.wait_for_function("() => window.testScoreNetwork['/api/download/104']?.aborted")

    def release_obsolete(self):
        self.reply_score(self.held.pop(104), 104)
        self.page.wait_for_function("() => window.testScoreNetwork['/api/download/104']?.finished")
        expect(self.card(104)).not_to_have_attribute("aria-busy", "true")
        self.page.evaluate("() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")


def details_are_secondary(test):
    page = test.page
    recommend = page.locator('#latestSongs .playlist-item[data-song="101"]')
    expect(recommend).to_be_visible()
    details = recommend.locator("..").locator(".song-expand")
    expect(details).to_have_accessible_name(re.compile("详情"))
    details.click()
    expect(page.locator("#songDetails")).to_contain_text("Studio fixture")
    assert "/api/song/101" in test.requests and not test.downloads, test.requests
    assert test.score()["name"] == "Original pulse"
    assert not page.evaluate("() => isPlaying")


def main_card_plays(test):
    test.card(101).click()
    test.wait_started(101)
    assert test.downloads == [101], test.downloads


def recommend_card_plays(test):
    test.page.locator('#latestSongs .playlist-item[data-song="101"]').click()
    test.wait_started(101)
    assert test.downloads == [101], test.downloads


def verify_failed_score(test, song):
    before = test.score()
    test.page.evaluate("() => {window.confirmedBefore = scores.current;}")
    test.card(song).click()
    expect(test.page.locator("#songAction")).to_have_class(re.compile(r"\berror\b"))
    expect(test.page.locator("#songAction")).to_be_visible()
    expect(test.card(song)).not_to_have_attribute("aria-busy", "true")
    expect(test.page.locator("#library")).to_be_visible()
    assert test.downloads == [song]
    assert test.score() == before
    assert test.page.evaluate("() => scores.current===window.confirmedBefore && !isPlaying")
    explanation = test.page.locator("#songAction").inner_text()
    assert re.search("曲谱|载入|下载|网络|HTTP", explanation), explanation
    return explanation


def switch_during_request(test):
    test.card(104).click()
    test.wait_held()
    test.card(105).click()
    test.wait_abort()
    test.wait_started(105)
    test.release_obsolete()
    assert test.score()["id"] == "105"
    assert test.downloads == [104, 105]


def close_or_cancel(test, close):
    before = test.score()
    test.card(104).click()
    test.wait_held()
    test.page.locator("#closePlaylistBtn" if close else "#cancelSongLoad").click()
    test.wait_abort()
    if close:
        expect(test.page.locator("#library")).to_be_hidden()
    else:
        expect(test.page.locator("#library")).to_be_visible()
    test.release_obsolete()
    assert test.score() == before and not test.page.evaluate("() => isPlaying"), test.score()
    if close:
        test.open_library()
    test.card(101).click()
    test.wait_started(101)
    assert test.downloads == [104, 101]


def gesture_recovery(test):
    page = test.page
    page.evaluate("""() => {
        const state = Object.getOwnPropertyDescriptor(AudioContext.prototype, 'state')
            || Object.getOwnPropertyDescriptor(BaseAudioContext.prototype, 'state');
        const resume = AudioContext.prototype.resume;
        window.rejectStartupAudio = true;
        window.resumeRejects = 0;
        Object.defineProperty(AudioContext.prototype, 'state', {
            configurable: true, get: function () {
                return window.rejectStartupAudio ? 'suspended' : state.get.call(this);
            },
        });
        AudioContext.prototype.resume = function (...args) {
            if (!window.rejectStartupAudio) return resume.apply(this, args);
            ++window.resumeRejects;
            return Promise.reject(new DOMException('Fixture blocked autoplay', 'NotAllowedError'));
        };
    }""")
    test.card(106).click()
    page.wait_for_function("() => currentSongId==='106' && !isPlaying && window.resumeRejects>0")
    expect(page.locator("#library")).to_be_hidden()
    guidance = page.locator('[role="status"],#toastStack').filter(
        has_text=re.compile("点.{0,15}播放|手动.{0,15}播放")
    )
    expect(guidance.first).to_be_visible()
    assert test.score()["id"] == "106"
    page.evaluate("() => {window.rejectStartupAudio = false;}")
    page.locator("#playBtn").click()
    test.wait_started(106)
    assert test.downloads == [106]


def run(directory, report):
    cases = [
        ("detail without download", details_are_secondary),
        ("catalog card plays", main_card_plays),
        ("recommended card plays", recommend_card_plays),
        ("malformed score preserves project", partial(verify_failed_score, song=102)),
        ("HTTP error preserves project", partial(verify_failed_score, song=103)),
        ("quick switch ignores late response", switch_during_request),
        ("closing library cancels pending song", partial(close_or_cancel, close=True)),
        ("cancel button preserves project", partial(close_or_cancel, close=False)),
        ("audio gesture rejection preserves score", gesture_recovery),
    ]
    results = []
    with serve_review(directory) as origin, sync_playwright() as playwright:
        browser = playwright.chromium.launch(channel="chrome", headless=True, args=[
            "--mute-audio", "--disable-background-networking", "--disable-sync", "--disable-component-update",
            "--no-proxy-server", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
        ])
        try:
            for name, run_case in cases:
                with browser.new_context(locale="zh-CN", service_workers="block") as context:
                    page = context.new_page()
                    page.set_default_timeout(8000)
                    test = Scenario(page, origin, directory == ROOT)
                    try:
                        test.setup()
                        detail = run_case(test)
                        csp = page.evaluate("window.testCsp")
                        assert not test.rejected and not test.errors and not csp, (test.rejected, test.errors, csp)
                        results.append({
                            "case": name, "passed": True, "scoreRequests": test.downloads,
                            "detail": detail, "rejectedRequests": test.rejected, "pageErrors": test.errors,
                            "cspErrors": csp,
                        })
                        print("PASS", name, flush=True)
                    except Exception as error:
                        results.append({
                            "case": name, "passed": False, "scoreRequests": test.downloads,
                            "detail": str(error), "rejectedRequests": test.rejected, "pageErrors": test.errors,
                        })
                        print("FAIL", name, str(error), test.requests, test.errors, flush=True)
        finally:
            browser.close()
    failures = [item for item in results if item["case"].endswith("preserves project")
                and item["case"].startswith(("malformed", "HTTP")) and item["passed"]]
    if len(failures) == 2:
        def generalize(item):
            return re.sub("Malformed pulse|Unavailable pulse", "", item["detail"])
        distinct = generalize(failures[0]) != generalize(failures[1])
        for item in failures:
            item["distinctLoadFeedback"] = distinct
            item["passed"] = distinct
    report.parent.mkdir(parents=True, exist_ok=True)
    report.write_text(json.dumps(results, ensure_ascii=False, indent=2) + "\n")
    assert all(item["passed"] for item in results), f"See {report}"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path, nargs="?", default=ROOT)
    parser.add_argument("--report", type=Path, default=ROOT / ".test-output/studio-selection.json")
    args = parser.parse_args()
    directory = args.directory.resolve()
    if not (directory / "index.html").is_file():
        parser.error("Expected a local Studio build with index.html")
    run(directory, args.report)


if __name__ == "__main__":
    main()
