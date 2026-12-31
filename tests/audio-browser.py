#!/usr/bin/env python3
"""Exercise audio loading and recovery in both pages with controlled browser faults."""
import argparse
import json
from pathlib import Path
import struct

from playwright.sync_api import expect, sync_playwright


def midi():
    track = bytes([0, 0x90, 60, 100, 8, 0x80, 60, 0, 0, 0xFF, 47, 0])
    return (
        b"MThd"
        + struct.pack(">IHHH", 6, 0, 1, 96)
        + b"MTrk"
        + struct.pack(">I", len(track))
        + track
    )


def scenario(browser, page_file, mode):
    context = browser.new_context(offline=True, service_workers="block", locale="en-US")
    outbound = []
    errors = []

    def reject(route):
        outbound.append(route.request.url)
        route.abort()

    context.route("http*://**/*", reject)
    page = context.new_page()
    page.set_default_timeout(10000)
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.add_init_script(
        """(() => {
        const failures=MODE;
        try{localStorage.setItem('cbnd_online_textures','off');}catch(_){}
        window.audioProbe={attempts:0,mode:failures,states:[]};
        document.addEventListener('cbnote:audio-samples',()=>{
            audioProbe.states.push(getAudioSampleState().status);
        });
        if(failures==='unsupported'){
            Object.defineProperty(window,'AudioContext',{value:undefined,configurable:true});
            Object.defineProperty(window,'webkitAudioContext',{value:undefined,configurable:true});
            return;
        }
        const prototype=AudioContext.prototype;
        const decode=prototype.decodeAudioData;
        prototype.decodeAudioData=function(...args){
            const n=++audioProbe.attempts;
            if(audioProbe.mode==='failed'||(audioProbe.mode==='partial'&&n===2)){
                return Promise.reject(new DOMException('Synthetic decoder failure','EncodingError'));
            }
            return decode.apply(this,args);
        };
    })()""".replace(
            "MODE", json.dumps(mode)
        )
    )
    page.goto(page_file.as_uri() + "?notice=false&lang=en")
    panel = page.locator("#audioWarning")
    expected = {
        "normal": "ready",
        "partial": "partial",
        "failed": "failed",
        "unsupported": "unsupported",
    }[mode]
    page.wait_for_function("value=>getAudioSampleState().status===value", arg=expected)
    state = page.evaluate("() => getAudioSampleState()")
    attempts = page.evaluate("() => audioProbe.attempts")
    assert state["total"] == 16, state
    if mode == "normal":
        assert state["loaded"] == 16 and attempts == 16, (state, attempts)
        expect(panel).to_be_hidden()
    else:
        expect(panel).to_be_visible()
        expect(panel).to_contain_text("Structure generation still works")
    if mode in ("partial", "failed"):
        assert state["reason"] == "decode", state
        assert state["loaded"] == (15 if mode == "partial" else 0), state
        expect(page.locator("#retrySamples")).to_be_enabled()
        page.evaluate("() => {audioProbe.mode='normal';}")
        page.locator("#retrySamples").click()
        page.wait_for_function(
            "() => getAudioSampleState().status==='ready'&&getAudioSampleState().loaded===16"
        )
        expect(panel).to_be_hidden()
        final_attempts = page.evaluate("() => audioProbe.attempts")
        assert final_attempts == (17 if mode == "partial" else 32), final_attempts
    if mode == "unsupported":
        assert (
            state["reason"] in ("unsupported", "context")
            and state["loaded"] == 0
            and not attempts
        ), state
    page.locator("#fileInput").set_input_files(
        dict(name="audio-check.mid", mimeType="audio/midi", buffer=midi())
    )
    page.wait_for_function("() => currentFileOrigin==='local'&&currentNotes.length===1")
    assert page.evaluate("() => scores.encodeCBND().byteLength>0")
    final = page.evaluate("() => ({status:getAudioSampleState(),...audioProbe})")
    assert expected in final["states"], final
    if mode in ("partial", "failed"):
        assert final["states"].count("ready") == 1, final
    assert not errors, errors
    assert all(
        url.startswith("https://api.c.zero0.asia/api/health") for url in outbound
    ), outbound
    context.close()
    return dict(mode=mode, before=state, final=final, generated=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("site", type=Path)
    parser.add_argument("--dev", action="store_true")
    parser.add_argument("--report", type=Path)
    args = parser.parse_args()
    root = args.site.resolve(strict=True)
    filename = "dev.html" if args.dev else "index.html"
    with sync_playwright() as pw:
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
            report = {
                label: [
                    scenario(browser, path, mode)
                    for mode in ("normal", "partial", "failed", "unsupported")
                ]
                for label, path in (
                    ("studio", root / filename),
                    ("classic", root / "classic" / filename),
                )
            }
        finally:
            browser.close()
    output = json.dumps(report, indent=2)
    if args.report:
        args.report.write_text(output + "\n")
    print(output)


if __name__ == "__main__":
    main()
