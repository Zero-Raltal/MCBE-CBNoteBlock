#!/usr/bin/env python3
"""Classic selection with an entirely intercepted catalogue and synthetic notes."""
import argparse
from contextlib import nullcontext
from importlib import import_module
import json
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import Error, expect, sync_playwright


def midi():
    track = bytes([0, 0x90, 60, 100, 8, 0x80, 60, 0, 0, 0xFF, 47, 0])
    return b"MThd\0\0\0\6\0\0\0\1\0\x60MTrk" + len(track).to_bytes(4, "big") + track


def cbnd(pitch):
    fields = [(20, 8), (0, 16), (0, 4), (pitch, 7), (1, 16), (41, 16), (65535, 16)]
    bits = "".join(f"{value:0{length}b}" for value, length in fields)
    bits += "0" * (-len(bits) % 8)
    return int(bits, 2).to_bytes(len(bits) // 8, "big")


def run(browser, entry, readonly=False, review=False):
    origin = urlsplit(entry).netloc if review else "api.c.zero0.asia"
    context = browser.new_context(
        offline=not review, service_workers="block", locale="en-US"
    )
    observed, blocked, errors, delayed = [], [], [], {}
    a = dict(id=42, name="First fixture", group=1, tempo=20, downloads=0)
    b = dict(id=43, name="Second fixture", sec=2, group=1, tempo=20, downloads=0)
    bad = dict(id=44, name="Third fixture", sec=2, group=1, tempo=20, downloads=0)
    cors = {"Access-Control-Allow-Origin": "*"}
    mode = {"42": "success", "43": "success", "44": "success"}
    declared = {
        "/api/health": dict(ok=True, count=3),
        "/api/random": dict(ok=True, data=[a, b, bad]),
        "/api/songs": dict(ok=True, items=[a, b, bad], total=3, totalPages=1),
        "/api/song/42": dict(ok=True, data=dict(a, sec=2, source="Synthetic details")),
        "/api/upload/quota": dict(
            ok=True, data=dict(rights=dict(sourceMaxLen=200, sourceRequiredFor=[2, 4]))
        ),
    }

    def fulfill(route):
        req = route.request
        url = urlsplit(req.url)
        if (
            review
            and req.method == "GET"
            and req.is_navigation_request()
            and req.url == entry + "?notice=false"
        ):
            return route.continue_()
        observed.append((req.method, url.path))
        if req.method != "GET" or req.post_data is not None or url.netloc != origin:
            blocked.append((req.method, url.hostname, url.path))
            return route.abort()
        if url.path in declared and (
            url.path != "/api/upload/quota" or not (readonly or review)
        ):
            return route.fulfill(status=200, json=declared[url.path], headers=cors)
        if url.path.startswith("/api/download/"):
            song = url.path.rsplit("/", 1)[1]
            action = mode.get(song)
            if action == "stall":
                delayed[song] = route
                return
            if action == "missing":
                return route.fulfill(
                    status=404,
                    json=dict(error=dict(code="SONG_NOT_FOUND")),
                    headers=cors,
                )
            if action == "bad":
                return route.fulfill(
                    body=b"broken fixture",
                    content_type="application/octet-stream",
                    headers=cors,
                )
            if action == "success":
                return route.fulfill(
                    body=cbnd(48 if song == "42" else 57),
                    content_type="application/octet-stream",
                    headers=cors,
                )
        blocked.append((req.method, url.hostname, url.path))
        return route.abort()

    context.route("http*://**/*", fulfill)
    page = context.new_page()
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.add_init_script(
        """
        window.fixtureNotes=[];
        const start=AudioBufferSourceNode.prototype.start;
        AudioBufferSourceNode.prototype.start=function(...args){
            fixtureNotes.push({id:currentSongId,pitch:this.playbackRate.value});
            return start.apply(this,args);
        };
    """
    )
    page.goto(entry + "?notice=false")
    recommendation = page.locator("#latestSongs .pl-song-card")
    expect(recommendation).to_have_count(3)
    first = recommendation.filter(has_text="First fixture")
    button = first.get_by_role("button", name="Details for First fixture")
    button.click()
    expect(first.get_by_text("Synthetic details", exact=False)).to_be_visible()
    assert not any("/api/download/" in url for _, url in observed)
    assert page.evaluate("!currentFile && !isPlaying")
    if readonly:
        expect(first.locator(".pl-song-play")).to_be_disabled()
        assert not blocked and not errors
        context.close()
        return dict(readonly=True, calls=observed, details=True, downloads=0)
    button.click()
    expect(first.locator(".pl-song-detail")).to_be_hidden()
    page.locator("#fileInput").set_input_files(
        dict(name="local-fixture.mid", mimeType="audio/midi", buffer=midi())
    )
    page.wait_for_function("() => currentFileOrigin==='local'&&currentNotes.length===1")
    snapshot = """()=>[currentFileOrigin,originalFileName,currentSongId,currentNotes.map(n=>n.key),
        document.querySelector('#fileInput').files[0]?.name??null]"""
    initial = page.evaluate(snapshot)

    def status(panel):
        return page.locator(f"{panel} [data-selection-panel] [role=status]")

    first_play = first.get_by_role("button", name="Play First fixture")
    third_play = recommendation.filter(has_text="Third fixture").get_by_role(
        "button", name="Play Third fixture"
    )
    mode["44"] = "missing"
    third_play.click()
    expect(status("#playlistQuick")).to_contain_text("Could not load Third fixture")
    assert page.evaluate(snapshot) == initial

    mode["44"] = "bad"
    third_play.click()
    expect(status("#playlistQuick")).to_contain_text(
        "The score file could not be opened."
    )
    assert page.evaluate(snapshot) == initial

    page.locator("#openPlaylistBtn").click()
    list_first = page.locator('#playlistList .pl-song-card[data-id="42"]')
    expect(
        list_first.get_by_role("button", name="Details for First fixture")
    ).to_be_visible()
    mode["42"] = "stall"
    list_first.get_by_role("button", name="Play First fixture").click()
    expect(status("#playlistModal")).to_contain_text("Loading First fixture")
    page.locator("#playlistModal .pl-selection-cancel").click()
    expect(status("#playlistModal")).to_contain_text("Loading cancelled.")

    def release(song):
        if song in delayed:
            route = delayed.pop(song)
            try:
                route.fulfill(
                    body=cbnd(48), content_type="application/octet-stream", headers=cors
                )
            except Error:
                pass  # Chromium invalidates the route when AbortController wins.

    release("42")
    assert page.evaluate(snapshot) == initial

    list_first.get_by_role("button", name="Play First fixture").click()
    expect(status("#playlistModal")).to_contain_text("Loading First fixture")
    page.locator("#closePlaylistBtn").click()
    release("42")
    assert page.evaluate(snapshot) == initial

    first_play.click()
    expect(status("#playlistQuick")).to_contain_text("Loading First fixture")
    second_play = recommendation.filter(has_text="Second fixture").get_by_role(
        "button", name="Play Second fixture"
    )
    second_play.click()
    page.wait_for_function(
        "() => currentSongId==='43'&&isPlaying&&fixtureNotes.some(note=>note.id==='43')"
    )
    release("42")
    assert page.evaluate("currentSongId==='43' && currentFileOrigin==='online'")
    assert page.evaluate("currentNotes[0].key===57")
    assert page.evaluate("!fixtureNotes.some(note=>note.id==='42')")
    expect(page.locator("#apiUploadBox")).to_be_hidden()

    mode["44"] = "bad"
    online = page.evaluate(snapshot)
    third_play.click()
    expect(status("#playlistQuick")).to_contain_text("Could not load Third fixture")
    assert page.evaluate(snapshot) == online
    assert not blocked and not errors, (blocked, errors)
    assert not any(
        method != "GET" or url.startswith("/api/upload/check")
        for method, url in observed
    )
    evidence = dict(
        readonly=False,
        details=True,
        http_failure_restored=True,
        bad_file_restored=True,
        cancel_restored=True,
        closing_restored=True,
        latest_won=True,
        old_track_never_started=True,
        web_audio_source_started=True,
        post_calls=0,
        calls=observed,
        started_notes=page.evaluate("fixtureNotes"),
    )
    context.close()
    return evidence


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("path", nargs="?", type=Path, default=Path("classic/dev.html"))
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--readonly", action="store_true")
    modes.add_argument(
        "--review",
        action="store_true",
        help="Serve the review index.html over loopback",
    )
    parser.add_argument("--report", type=Path)
    args = parser.parse_args()
    path = args.path.resolve(strict=True)
    if args.review and path.name != "index.html":
        parser.error("Review mode expects the Classic review index.html")
    target = (
        import_module("studio-selection").serve_review(path.parent)
        if args.review
        else nullcontext(path.as_uri())
    )
    with target as entry, sync_playwright() as pw:
        browser = pw.chromium.launch(
            channel="chrome",
            headless=True,
            args=[
                "--mute-audio",
                "--disable-background-networking",
                "--disable-component-update",
                "--disable-sync",
            ],
        )
        try:
            evidence = run(browser, entry, readonly=args.readonly, review=args.review)
        finally:
            browser.close()
    result = json.dumps(evidence, ensure_ascii=False, indent=2)
    if args.report:
        args.report.write_text(result + "\n")
    print(result)


if __name__ == "__main__":
    main()
