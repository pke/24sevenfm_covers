"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { createHandler, normalizedTrackMetadata } = require("./_lib/backdrop");

const album = "Chief Of War";
const artist = "Hans Zimmer & James Everingham";
const track = "Ka\u02bbiana Ascends";

test("restores the Chief of War okina lost in the station's metadata", () => {
    assert.deepEqual(normalizedTrackMetadata(album, "Ka?iana Ascends", "Hans Zimmer &amp; James Everingham"), {
        album, track, artist,
    });
    for (const supplied of [track, "Ka&#699;iana Ascends", "Ka&#x2bb;iana Ascends"])
        assert.equal(normalizedTrackMetadata(album, supplied, artist).track, track);
});

test("metadata responses carry the restored okina as UTF-8 with and without artwork", async () => {
    for (const art of ["0", "1"]) {
        let providerCalled = false;
        const handler = createHandler({
            env: { TMDB_READ_TOKEN: "test" },
            fetchImpl: async () => { providerCalled = true; return Response.json({ results: [] }); },
        });
        const headers = new Map();
        const res = { statusCode: 200, setHeader(key, value) { headers.set(key.toLowerCase(), value); },
            end(body) { this.body = body; } };
        await handler({ method: "GET", headers: {}, query: {
            album, track: "Ka?iana Ascends", artist: "Hans Zimmer &amp; James Everingham", providers: "tmdb", art,
        } }, res);
        assert.equal(res.statusCode, 200);
        const bytes = Buffer.from(res.body, "utf8");
        assert.deepEqual(JSON.parse(bytes.toString("utf8")).metadata, { album, track, artist });
        assert.ok(bytes.includes(Buffer.from([0xca, 0xbb])));
        assert.match(headers.get("content-type"), /charset=utf-8/i);
        assert.equal(providerCalled, art === "1");
    }
});

test("unrelated tracks, credits and real question marks are preserved", () => {
    for (const [otherAlbum, otherTrack, otherArtist] of [
        ["Other Album", "Ka?iana Ascends", artist],
        [album, "Ka?iana Ascends", "Other Composer"],
        [album, "Why?", artist],
        [album, "Unknown? Title", artist],
    ]) assert.deepEqual(normalizedTrackMetadata(otherAlbum, otherTrack, otherArtist), {
        album: otherAlbum, track: otherTrack, artist: otherArtist,
    });
});
