"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { createHandler } = require("./_lib/backdrop");

test("Desperado's licensed Bella recording resolves the 1995 film and its fanart in both orientations", async () => {
    for (const portrait of [false, true]) {
        const requests = [];
        const handler = createHandler({
            env: { TMDB_READ_TOKEN: "test", FANART_API_KEY: "test" },
            fetchImpl: async url => {
                const request = new URL(url); requests.push(request);
                if (request.pathname === "/3/search/movie") {
                    assert.equal(request.searchParams.get("query"), "Desperado");
                    assert.equal(request.searchParams.get("primary_release_year"), "1995");
                    return Response.json({ results: [{ id: 8068, title: "Desperado", release_date: "1995-08-25",
                        backdrop_path: "/desperado.jpg", poster_path: "/desperado-poster.jpg" }] });
                }
                if (request.pathname === "/3/search/tv") {
                    assert.equal(request.searchParams.get("first_air_date_year"), "1995");
                    return Response.json({ results: [] });
                }
                if (request.hostname === "webservice.fanart.tv") {
                    assert.equal(request.pathname, "/v3/movies/8068");
                    return Response.json({
                        moviebackground: [{ url: "https://assets.fanart.tv/fanart/desperado-1995.jpg" }],
                        movieposter: [{ url: "https://assets.fanart.tv/fanart/desperado-1995-poster.jpg" }],
                        hdmovielogo: [{ url: "https://assets.fanart.tv/fanart/desperado-1995-logo.png", lang: "en" }],
                    });
                }
                throw new Error("Unexpected request: " + request.pathname);
            },
            tintForImage: async () => [10, 20, 30],
        });
        const res = { statusCode: 200, setHeader() {}, end(body) { this.body = JSON.parse(body); } };
        await handler({ method: "GET", headers: {}, query: {
            album: "Desperado", track: "Bella", artist: "Carlos Santana", logos: "1",
            providers: "fanart,tmdb,tvmaze,steamgriddb",
            width: portrait ? "882" : "1280", height: portrait ? "1256" : "720",
        } }, res);
        assert.equal(res.statusCode, 200, JSON.stringify(res.body));
        assert.deepEqual(res.body.media, { id: 8068, title: "Desperado", type: "movie" });
        assert.equal(res.body.source, "fanart");
        assert.equal(res.body.backdrop, "https://assets.fanart.tv/fanart/desperado-1995"
            + (portrait ? "-poster" : "") + ".jpg");
        assert.deepEqual(res.body.logo, { url: "https://assets.fanart.tv/fanart/desperado-1995-logo.png", source: "fanart" });
        assert.deepEqual(res.body.metadata, { album: "Desperado", track: "Bella", artist: "Carlos Santana" });
        assert.ok(!requests.some(request => request.pathname.includes("/person")
            || request.hostname === "www.steamgriddb.com"));
    }
});

test("the Desperado recording mapping requires all three verified metadata fields", async () => {
    for (const [album, track, artist] of [
        ["Desperado", "Other Song", "Carlos Santana"],
        ["Desperado", "Bella", "Other Performer"],
        ["Other Album", "Bella", "Carlos Santana"],
        ["Desperado (1987)", "Bella", "Carlos Santana"],
    ]) {
        const requests = [];
        const handler = createHandler({
            env: { TMDB_READ_TOKEN: "test" },
            fetchImpl: async url => { requests.push(new URL(url)); return Response.json({ results: [] }); },
        });
        const res = { statusCode: 200, setHeader() {}, end(body) { this.body = JSON.parse(body); } };
        await handler({ method: "GET", headers: {}, query: { album, track, artist, providers: "tmdb" } }, res);
        assert.equal(res.statusCode, 200);
        assert.equal(res.body.media, null);
        assert.ok(requests.some(request => request.pathname === "/3/search/person"));
        assert.ok(!requests.some(request => request.searchParams.get("primary_release_year") === "1995"));
    }
});
