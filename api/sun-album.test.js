"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { createHandler } = require("./_lib/backdrop");

function response() {
    return { statusCode: 200, setHeader() {}, end(body) { this.body = JSON.parse(body); } };
}

test("Bergersen's Sun keeps its album metadata without unrelated screen art, logos or ratings", async () => {
    for (const track of ["Starchild", "Final Frontier"]) for (const portrait of [false, true]) {
        const handler = createHandler({
            env: {},
            fetchImpl: async () => { throw new Error("This standalone album must not contact a screen/game provider"); },
        });
        const res = response();
        await handler({ method: "GET", headers: {}, query: {
            album: "Sun", track, artist: "Thomas Bergersen", providers: "fanart,tmdb,tvmaze,steamgriddb",
            logos: "1", backdrops: "1", artwork_info: "1", ratings: "DE,US",
            width: portrait ? "882" : "1280", height: portrait ? "1256" : "720",
        } }, res);
        assert.equal(res.statusCode, 200, JSON.stringify(res.body));
        assert.equal(res.body.media, null);
        assert.equal(res.body.backdrop, null);
        assert.equal(res.body.source, null);
        assert.ok(!res.body.logo);
        assert.ok(!res.body.backdrops?.length);
        assert.deepEqual(res.body.certifications, []);
        assert.deepEqual(res.body.metadata, { album: "Sun", track, artist: "Thomas Bergersen" });
    }
});

test("another composer's Sun remains eligible for normal screen matching", async () => {
    const requests = [];
    const handler = createHandler({
        env: { TMDB_READ_TOKEN: "test" },
        fetchImpl: async url => {
            const request = new URL(url); requests.push(request);
            if (request.pathname === "/3/search/person") return Response.json({ results: [] });
            if (request.pathname === "/3/search/multi") return Response.json({ results: [
                { id: 501, title: "Sun", media_type: "movie", backdrop_path: "/sun-film.jpg" },
            ] });
            throw new Error("Unexpected request: " + request.pathname);
        },
        tintForImage: async () => [10, 20, 30],
    });
    const res = response();
    await handler({ method: "GET", headers: {}, query: {
        album: "Sun", track: "Main Theme", artist: "Other Composer", providers: "tmdb",
    } }, res);
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    assert.deepEqual(res.body.media, { id: 501, title: "Sun", type: "movie" });
    assert.equal(res.body.source, "tmdb");
    assert.ok(res.body.backdrop.endsWith("/sun-film.jpg"));
    assert.ok(requests.some(request => request.pathname === "/3/search/multi"));
});

test("the standalone-album rule does not swallow different album names or dated releases", async () => {
    for (const album of ["Sunshine", "Sun (2026)"]) {
        const requests = [];
        const handler = createHandler({
            env: { TMDB_READ_TOKEN: "test" },
            fetchImpl: async url => { requests.push(new URL(url)); return Response.json({ results: [] }); },
        });
        const res = response();
        await handler({ method: "GET", headers: {}, query: {
            album, track: "Starchild", artist: "Thomas Bergersen", providers: "tmdb",
        } }, res);
        assert.equal(res.statusCode, 200);
        assert.ok(requests.some(request => request.pathname.startsWith("/3/search/")));
        assert.equal(res.body.metadata.album, album);
    }
});
