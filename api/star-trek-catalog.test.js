"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { createHandler, backdropTitleCandidatesFor, mediaHintForAlbum } = require("./_lib/backdrop");

const album = "Star Trek VIII: First Contact";
const movie = { id: 199, title: "Star Trek: First Contact", media_type: "movie",
    release_date: "1996-11-22", backdrop_path: "/contact.jpg", poster_path: "/contact-poster.jpg" };

test("numbered Star Trek catalogue aliases preserve full titles and release years", () => {
    for (const [roman, arabic, subtitle] of [
        ["I", "1", "The Motion Picture"], ["VII", "7", "Generations"],
        ["VIII", "8", "First Contact"], ["IX", "9", "Insurrection"], ["X", "10", "Nemesis"],
    ]) for (const number of [roman, arabic]) {
        const title = `Star Trek ${number}: ${subtitle}`;
        assert.deepEqual(backdropTitleCandidatesFor(title, "Main Title"), [title, "Star Trek: " + subtitle]);
        assert.equal(mediaHintForAlbum(title), "movie");
    }
    assert.deepEqual(backdropTitleCandidatesFor(album + " (1996)", "Main Title"), [
        album + " (1996)", "Star Trek: First Contact (1996)",
    ]);
    for (const title of ["Star Trek VII: First Contact", "Star Trek VIII: Unknown Frontier",
        "Star Trek VVIII: First Contact", "Other Franchise VIII: First Contact",
        "Star Trek II: The Wrath of Khan", "Star Trek: Voyager"]) {
        assert.deepEqual(backdropTitleCandidatesFor(title, "Main Title"), [title]);
    }
});

async function resolve(portrait, wrongComposer = false) {
    const queries = [], requests = [];
    const personId = wrongComposer ? 9999 : 1760;
    const artist = wrongComposer ? "Other Composer" : "Jerry Goldsmith";
    const handler = createHandler({
        env: { TMDB_READ_TOKEN: "test", FANART_API_KEY: "test" },
        fetchImpl: async url => {
            const request = new URL(url); requests.push(request);
            if (request.pathname === "/3/search/person") return Response.json({ results: [
                { id: personId, name: artist, known_for_department: "Sound" },
            ] });
            if (request.pathname === "/3/search/multi") {
                queries.push(request.searchParams.get("query"));
                return Response.json({ results: [movie] });
            }
            if (request.pathname === `/3/person/${personId}/combined_credits`) return Response.json({ crew: [] });
            if (request.pathname === "/3/movie/199/credits") return Response.json({ crew: [
                { id: 1760, job: "Original Music Composer" },
            ] });
            if (request.hostname === "webservice.fanart.tv") {
                assert.equal(request.pathname, "/v3/movies/199");
                return Response.json({
                    moviebackground: [{ url: "https://assets.fanart.tv/fanart/contact.jpg" }],
                    movieposter: [{ url: "https://assets.fanart.tv/fanart/contact-poster.jpg" }],
                    hdmovielogo: [{ url: "https://assets.fanart.tv/fanart/contact-logo.png", lang: "en" }],
                });
            }
            throw new Error("Unexpected request: " + request.pathname);
        },
        tintForImage: async () => [10, 20, 30],
    });
    const res = { statusCode: 200, setHeader() {}, end(body) { this.body = JSON.parse(body); } };
    await handler({ method: "GET", headers: {}, query: {
        album, track: "Main Title (Alternate)", artist, logos: "1", providers: "fanart,tmdb",
        width: portrait ? "882" : "1280", height: portrait ? "1256" : "720",
    } }, res);
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    return { result: res.body, queries, requests };
}

test("First Contact's numbered album finds fanart and its logo while retaining composer validation", async () => {
    for (const portrait of [false, true]) {
        const { result, queries, requests } = await resolve(portrait);
        assert.deepEqual(queries, [album, "Star Trek: First Contact"]);
        assert.deepEqual(result.media, { id: 199, title: "Star Trek: First Contact", type: "movie" });
        assert.equal(result.source, "fanart");
        assert.equal(result.backdrop, "https://assets.fanart.tv/fanart/contact" + (portrait ? "-poster" : "") + ".jpg");
        assert.deepEqual(result.logo, { url: "https://assets.fanart.tv/fanart/contact-logo.png", source: "fanart" });
        assert.deepEqual(result.metadata, { album, track: "Main Title (Alternate)", artist: "Jerry Goldsmith" });
        assert.ok(requests.some(request => request.pathname === "/3/movie/199/credits"));
    }
});

test("a numbered catalogue alias cannot bypass a conflicting composer credit", async () => {
    const { result, requests } = await resolve(true, true);
    assert.equal(result.media, null);
    assert.equal(result.backdrop, null);
    assert.ok(!requests.some(request => request.hostname === "webservice.fanart.tv"));
});
