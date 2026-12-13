"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { cleanMovieTitle, createHandler, normalizedTrackMetadata } = require("./_lib/backdrop");

const track = "Alexander's Ragtime Band";
const artist = "Irving Berlin; I Salonisti";

test("Back to Titanic restores the catalogue prefix without changing the song or performers", async () => {
    assert.deepEqual(normalizedTrackMetadata("Titanic, Back To", track, artist), {
        album: "Back to Titanic", track, artist,
    });
    for (const album of ["Titanic, Back To", "Back to Titanic"]) {
        const handler = createHandler({ fetchImpl: async () => { throw new Error("Unexpected provider request"); } });
        const res = { setHeader() {}, end(body) { this.body = JSON.parse(body); } };
        await handler({ method: "GET", headers: {}, query: { album, track, artist, art: "0" } }, res);
        assert.equal(res.statusCode, 200);
        assert.deepEqual(res.body.metadata, { album: "Back to Titanic", track, artist });
    }
    assert.equal(cleanMovieTitle("Back to the Future"), "Back to the Future");
    assert.equal(cleanMovieTitle("Future, Back To"), "Back to Future");
});

test("both Back to Titanic spellings resolve the original film for soundtrack performers and score tracks", async () => {
    for (const album of ["Titanic, Back To", "Back to Titanic"])
        for (const [song, performer] of [[track, artist], ["Titanic Suite", "James Horner"],
            ["An Irish Party In Third Class", "Gaelic Storm"]])
            for (const portrait of [false, true]) {
                const requests = [];
                const handler = createHandler({
                    env: { TMDB_READ_TOKEN: "test", FANART_API_KEY: "test" },
                    fetchImpl: async url => {
                        const request = new URL(url);
                        requests.push(request);
                        if (request.pathname === "/3/search/movie") {
                            assert.equal(request.searchParams.get("query"), "Titanic");
                            assert.equal(request.searchParams.get("primary_release_year"), "1997");
                            return Response.json({ results: [{ id: 597, title: "Titanic", release_date: "1997-11-18",
                                backdrop_path: "/titanic.jpg", poster_path: "/titanic-poster.jpg" }] });
                        }
                        if (request.pathname === "/3/search/tv") return Response.json({ results: [] });
                        if (request.hostname === "webservice.fanart.tv") {
                            assert.equal(request.pathname, "/v3/movies/597");
                            return Response.json({
                                moviebackground: [{ url: "https://assets.fanart.tv/fanart/titanic.jpg" }],
                                movieposter: [{ url: "https://assets.fanart.tv/fanart/titanic-poster.jpg" }],
                                hdmovielogo: [{ url: "https://assets.fanart.tv/fanart/titanic-logo.png", lang: "en" }],
                            });
                        }
                        throw new Error("Unexpected request: " + request.pathname);
                    },
                    tintForImage: async () => [10, 20, 30],
                });
                const res = { setHeader() {}, end(body) { this.body = JSON.parse(body); } };
                await handler({ method: "GET", headers: {}, query: {
                    album, track: song, artist: performer, logos: "1", providers: "fanart,tmdb,tvmaze,steamgriddb",
                    width: portrait ? "882" : "1280", height: portrait ? "1256" : "720",
                } }, res);
                assert.equal(res.statusCode, 200, JSON.stringify(res.body));
                assert.deepEqual(res.body.media, { id: 597, title: "Titanic", type: "movie" });
                assert.equal(res.body.source, "fanart");
                assert.equal(res.body.backdrop, "https://assets.fanart.tv/fanart/titanic" + (portrait ? "-poster" : "") + ".jpg");
                assert.deepEqual(res.body.logo, { url: "https://assets.fanart.tv/fanart/titanic-logo.png", source: "fanart" });
                assert.deepEqual(res.body.metadata, { album: "Back to Titanic", track: song, artist: performer });
                assert.ok(!requests.some(request => request.pathname.includes("/person")
                    || request.hostname === "www.steamgriddb.com"));
            }
});

test("the companion album mapping does not route unrelated albums, revisions or the same song to Titanic", async () => {
    for (const album of ["Back to Titanic (2024)", "Titanic, Back To (2024)",
        "Back to Titanic: Another Collection", "Back to the Future", "Another Album"]) {
        const requests = [];
        const handler = createHandler({
            env: { TMDB_READ_TOKEN: "test" },
            fetchImpl: async url => { requests.push(new URL(url)); return Response.json({ results: [] }); },
        });
        const res = { setHeader() {}, end(body) { this.body = JSON.parse(body); } };
        await handler({ method: "GET", headers: {}, query: { album, track, artist, providers: "tmdb" } }, res);
        assert.equal(res.statusCode, 200);
        assert.equal(res.body.media, null);
        assert.ok(requests.some(request => request.pathname === "/3/search/person"));
        assert.ok(!requests.some(request => request.searchParams.get("primary_release_year") === "1997"));
    }
});
