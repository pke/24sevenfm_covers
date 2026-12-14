"use strict";

const { AsyncLocalStorage } = require("node:async_hooks");
const { createHash } = require("node:crypto");
const { createMetadataCache } = require("./metadata_cache");
const diagnostics = require("./diagnostics");
const he = require("he");

const CACHE_SECONDS = 60 * 60 * 24 * 30 * 6;
const MISS_CACHE_SECONDS = 15 * 60;
// A TV result may need TMDB search, external IDs, fanart, and a tint thumbnail in
// sequence. Keep each leg short enough that the common four-stage path remains
// inside the 20 s client deadline even when every upstream stalls.
const PROVIDER_TIMEOUT_MS = 3000;
const debugLogContext = new AsyncLocalStorage();
let debugRequestSequence = 0;
const MAX_TINT_IMAGE_BYTES = 8 * 1024 * 1024;
// Covers UHD (3840x2160), DCI 4K (4096x2160), and rotated portrait equivalents.
const MAX_TINT_IMAGE_PIXELS = 4096 * 2160;
const MAX_TINT_URL_LENGTH = 512;
const MAX_TINT_REDIRECTS = 2;
const MAX_TRACK_PREFIX_CANDIDATES = 8;
const DEFAULT_ORIGIN = "https://24sevenfm-covers.dudesoft.app";
// Exact station metadata that resolves an otherwise ambiguous
// catalog title. Only the fields present on an entry participate in its match.
const METADATA_RESOLUTIONS = Object.freeze([
    Object.freeze({
        // Angela Lansbury sings Mrs. Potts' title song in Disney's 1991 film,
        // rather than either of the same-title TV series or the 2017 remake.
        album: "Beauty & The Beast",
        artist: "Angela Lansbury",
        title: "Beauty and the Beast (1991)",
        hint: "movie",
    }),
    Object.freeze({
        // The original Gaston recording credits its singers, not score composer
        // Alan Menken; this cast belongs to Disney's 1991 animated film.
        album: "Beauty & The Beast",
        track: "Gaston",
        artist: "Jesse Corti, Richard White & Chorus",
        title: "Beauty and the Beast (1991)",
        hint: "movie",
    }),
    Object.freeze({
        album: "V",
        artist: "Joe Harnell",
        title: "V (1983)",
        hint: "tv",
    }),
    Object.freeze({
        album: "Escape From Television",
        track: "Tubbs And Valerie",
        artist: "Jan Hammer",
        title: "Miami Vice (1984)",
        hint: "tv",
    }),
    Object.freeze({
        album: "Ad Astra",
        track: "Says",
        artist: "Nils Frahm",
        title: "Ad Astra (2019)",
        hint: "movie",
    }),
    Object.freeze({
        // Sony's 1995 soundtrack includes Santana's existing song Bella;
        // its performer need not be credited as the film's score composer.
        album: "Desperado",
        track: "Bella",
        artist: "Carlos Santana",
        title: "Desperado (1995)",
        hint: "movie",
    }),
    Object.freeze({
        album: "London",
        track: "I Luv U",
        artist: "Crystal Method, The",
        title: "London (2005)",
        hint: "movie",
    }),
    Object.freeze({
        album: "Kind Of Magic, A",
        track: "Who Wants To Live Forever",
        artist: "Queen",
        title: "Highlander (1986)",
        hint: "movie",
    }),
    Object.freeze({
        album: "Up Close & Personal",
        track: "Cafe",
        artist: "Thomas Newman",
        title: "Up Close & Personal (1996)",
        hint: "movie",
    }),
    Object.freeze({
        album: "xXx: The Return Of Xander Cage",
        title: "xXx: Return of Xander Cage (2017)",
        hint: "movie",
    }),
    Object.freeze({
        album: "Frozen 2",
        title: "Frozen II (2019)",
        hint: "movie",
    }),
    Object.freeze({
        // The composer's filmography confirms this English soundtrack title
        // belongs to the film catalogued under its Spanish original title.
        album: "Passage To Dawn",
        artist: "Diego Navarro",
        title: "Pasaje al amanecer",
        hint: "movie",
    }),
    Object.freeze({
        // Disney Records identifies this follow-up album as music inspired by
        // the 1994 original, rather than a film bearing its full album title.
        album: "Lion King, The: Hakuna Matata ...Rhythm Of The Pride Lands",
        title: "The Lion King (1994)",
        hint: "movie",
    }),
    Object.freeze({
        // Sony's companion soundtrack includes I Salonisti and other performers
        // as well as Horner's score for the 1997 film, not a separate 1998 film.
        album: "Back to Titanic",
        title: "Titanic (1997)",
        hint: "movie",
    }),
    Object.freeze({
        album: "Naked Gun 2 1/2, The",
        artist: "Ira Newborn",
        title: "The Naked Gun 2½: The Smell of Fear (1991)",
        hint: "movie",
    }),
    Object.freeze({
        album: "Heaven & Earth",
        artist: "Kitaro",
        title: "Heaven & Earth (1993)",
        hint: "movie",
    }),
    Object.freeze({
        album: "Love & Friendship",
        artist: "Mark Suozzo",
        title: "Love & Friendship (2016)",
        hint: "movie",
    }),
    Object.freeze({
        album: "Dralion",
        artist: "Cirque Du Soleil",
        title: "Cirque du Soleil: Dralion (2001)",
        hint: "movie",
    }),
    Object.freeze({
        album: "Medal Of Honor",
        track: "Attack On Fort Schmerzen",
        hint: "game",
    }),
    Object.freeze({
        album: "Romantic Duets From MGM Classics",
        track: "Be My Love",
        title: "The Toast of New Orleans (1950)",
        hint: "movie",
    }),
    Object.freeze({
        album: "Buffy The Vampire Slayer: Once More, With Feeling",
        title: "Buffy the Vampire Slayer",
        hint: "tv",
    }),
    Object.freeze({
        album: "Double Feature",
        track: "J*A*G",
        artist: "Bruce Broughton",
        title: "JAG",
        hint: "tv",
    }),
    Object.freeze({
        album: "Ale Filmy!",
        track: "Rosemary's Baby: Sleep Safe And Warm",
        artist: "Krzysztof Komeda, Leszek Mozdzer",
        title: "Rosemary's Baby (1968)",
        hint: "movie",
    }),
    Object.freeze({
        album: "X TV OST, Vol. 1",
        track: "Destiny (Piano Version)",
        artist: "Naoki Sato",
        title: "X (2001)",
        hint: "tv",
    }),
    Object.freeze({
        album: "Stranger Things 2",
        title: "Stranger Things",
        hint: "tv",
    }),
    Object.freeze({
        album: "Herman Wouk's War And Remembrance",
        artist: "Bob Corbert",
        title: "War and Remembrance (1988)",
        hint: "tv",
    }),
    Object.freeze({
        album: "Crash: Original Score From The Series, Vol. 1",
        artist: "Mark Isham & Cindy O'Connor",
        title: "Crash (2008)",
        hint: "tv",
    }),
    Object.freeze({
        album: "Simpsons, The: Songs In The Key Of Springfield",
        title: "The Simpsons",
        hint: "tv",
    }),
    Object.freeze({
        album: "Jazz Loves Disney 2: A Kind Of Magic",
        track: "Stay Awake",
        title: "Mary Poppins",
        hint: "movie",
    }),
    Object.freeze({
        album: "Midnight, Moonlight & Magic",
        track: "The Inspector Clouseau Theme",
        artist: "Henry Mancini",
        title: "The Pink Panther Strikes Again (1976)",
        hint: "movie",
    }),
    Object.freeze({
        album: "Indiana Jones: The Soundtracks Collection",
        track: "Indy's Very First Adventure",
        artist: "John Williams",
        title: "Indiana Jones and the Last Crusade (1989)",
        hint: "movie",
    }),
    Object.freeze({
        album: "Teenage Mutant Ninja Turtles Part II: The Secret Of The Ooze",
        artist: "John Duprez",
        title: "Teenage Mutant Ninja Turtles II: The Secret of the Ooze (1991)",
        hint: "movie",
    }),
    Object.freeze({
        album: "Music Of DC Comics, The: Volume 2",
        track: "The Flying Sequence / Can You Read My Mind? (Feat Margot Kidder) (1978)",
        artist: "John Williams",
        title: "Superman (1978)",
        hint: "movie",
    }),
    Object.freeze({
        album: "Riverdance",
        artist: "Bill Whelan",
        title: "Riverdance: The Show (1995)",
        hint: "movie",
    }),
    Object.freeze({
        album: "Kansas City",
        track: "Lullaby Of The Leaves",
        title: "Kansas City (1996)",
        hint: "movie",
    }),
    Object.freeze({
        album: "Kansas City",
        track: "Lafayette",
        artist: "Nicholas Payton, James Zollar, Olu Dara",
        title: "Kansas City (1996)",
        hint: "movie",
    }),
    Object.freeze({
        album: "Doctor Who: The 50th Anniversary Collection",
        track: "The Caves Of Androzani (Alternative Suite) [From \"The Caves Of Androzani\"]",
        title: "Doctor Who (1963)",
        hint: "tv",
    }),
    Object.freeze({
        album: "Doctor Who: The Snowmen / The Doctor, The Widow And The Wardrobe",
        artist: "Murray Gold",
        title: "Doctor Who (2005)",
        hint: "tv",
    }),
    Object.freeze({
        album: "Final Fantasy VII: Voices Of The Lifestream",
        title: "Final Fantasy VII",
        hint: "game",
    }),
    Object.freeze({
        album: "Enderal",
        title: "Enderal: Forgotten Stories",
        hint: "game",
    }),
    Object.freeze({
        album: "Witcher 3, The: Wild Hunt - Blood And Wine",
        title: "The Witcher 3: Wild Hunt",
        hint: "game",
    }),
    Object.freeze({
        album: "Journey, The: Hunter Returns",
        artist: "Junkie XL",
        title: "FIFA 18",
        hint: "game",
    }),
    Object.freeze({
        album: "Crysis",
        artist: "Inon Zur",
        hint: "game",
    }),
    Object.freeze({
        album: "Hand Of Fate II",
        artist: "Jeff Van Dyck",
        title: "Hand of Fate 2",
        hint: "game",
    }),
    Object.freeze({
        album: "Fable",
        track: "Fable Theme",
        artist: "Danny Elfman",
        hint: "game",
    }),
    Object.freeze({
        album: "Dead Cells - Soundtrack Part 1",
        artist: "Yoann Laulan",
        title: "Dead Cells",
        hint: "game",
    }),
    Object.freeze({
        album: "Pirates Of The Burning Sea, Vol. 1",
        artist: "Adam Gubman",
        title: "Pirates of the Burning Sea",
        hint: "game",
    }),
    Object.freeze({
        album: "Lord Of The Rings, The: The Battle For Middle-Earth 2",
        artist: "Jamie Christopherson",
        title: "The Lord of the Rings: The Battle for Middle-earth II",
        hint: "game",
    }),
    Object.freeze({
        album: "Outlaws",
        artist: "Clint Bajakian",
        title: "Outlaws + A Handful of Missions",
        hint: "game",
    }),
    Object.freeze({
        album: "Myst 3, Exile",
        artist: "Jack Wall",
        title: "Myst III: Exile",
        hint: "game",
    }),
    Object.freeze({
        album: "Legend Of Zelda, The (Ocarina Of Time: Hyrule Symphony)",
        title: "The Legend of Zelda: Ocarina of Time",
        hint: "game",
    }),
    Object.freeze({
        album: "Symphony Ys",
        track: "Chapter 2: Palace Of Destruction, Beat Of Terror, The Morning",
        artist: "Sound Team JDK",
        title: "Ys I: Ancient Ys Vanished",
        hint: "game",
    }),
    Object.freeze({
        album: "Symphony Ys",
        track: "Chapter 4: To Make The End Of Battle, Subterranean Canal, Lilia, Ice Ridge Of Noltia",
        artist: "Sound Team JDK",
        title: "Ys II: Ancient Ys Vanished – The Final Chapter",
        hint: "game",
    }),
    Object.freeze({
        album: "Alpha Centauri",
        artist: "George Christopoulos",
        suppress: true,
    }),
    Object.freeze({
        // Bergersen identifies Sun as his second solo album, not the unrelated
        // same-title films or TV series returned by screen-title searches.
        album: "Sun",
        artist: "Thomas Bergersen",
        suppress: true,
    }),
    Object.freeze({
        album: "Unearthed",
        artist: "E.S. Posthumus",
        suppress: true,
    }),
    Object.freeze({
        album: "Middle Earth",
        artist: "David Arkenstone",
        suppress: true,
    }),
    Object.freeze({
        album: "Stellaris: Utopia",
        title: "Stellaris",
        hint: "game",
    }),
    Object.freeze({
        album: "Enola Gay",
        artist: "Maurice Jarre",
        title: "Enola Gay: The Men, the Mission, the Atomic Bomb",
        hint: "movie",
    }),
    Object.freeze({
        album: "Rambo: First Blood",
        title: "First Blood",
        hint: "movie",
    }),
    Object.freeze({
        album: "Oblivion",
        artist: "m83",
        title: "Oblivion (2013)",
        hint: "movie",
    }),
    Object.freeze({
        album: "Dolores",
        artist: "Mark Kilian",
        title: "Dolores (2017)",
        hint: "movie",
    }),
    Object.freeze({
        album: "Treasured Island",
        artist: "Nicholas Dodd",
        title: "Treasure Island (2007)",
        hint: "movie",
    }),
    Object.freeze({
        album: "Summoning Of Spirits",
        track: "Crisis Healing Salve (Mint)",
        artist: "Hemophiliac, Christian Pacaud",
        title: "Tales of Phantasia",
        hint: "game",
    }),
    Object.freeze({
        album: "Summoning Of Spirits",
        track: "Deity (Martel)",
        artist: "Sir NutS",
        title: "Tales of Phantasia",
        hint: "game",
    }),
    Object.freeze({
        album: "Summoning Of Spirits",
        track: "Holy Judgement (Final Destination)",
        title: "Tales of Symphonia",
        hint: "game",
    }),
    Object.freeze({
        album: "Cinemagic",
        track: "Fratelli Chase",
        artist: "Dave Grusin",
        title: "The Goonies (1985)",
        hint: "movie",
    }),
    Object.freeze({
        album: "Phenomena",
        artist: "Goblin",
        title: "Phenomena (1985)",
        hint: "movie",
    }),
    Object.freeze({
        album: "Lowlife",
        artist: "Kreng",
        title: "Lowlife (2017)",
        hint: "movie",
    }),
    Object.freeze({
        album: "Zom-B Movie",
        artist: "Bear McCreary",
        title: "Chillerama (2011)",
        hint: "movie",
    }),
]);
// Exact corrections for malformed station track metadata. Keep these separate
// from METADATA_RESOLUTIONS: presentation-only fixes must not alter provider
// matching, media hints, or composer validation.
const TRACK_METADATA_CORRECTIONS = Object.freeze([
    Object.freeze({
        // The station feed has already replaced the Hawaiian okina with '?'.
        // Restore the verified soundtrack spelling only for this album/credit.
        album: "Chief Of War",
        track: "Ka?iana Ascends",
        artist: "Hans Zimmer & James Everingham",
        canonicalTrack: "Ka\u02bbiana Ascends",
    }),
    Object.freeze({
        album: "Jurassic World: Fallen Kingdom",
        track: "At Jurassic World's End Credits\\Suite",
        artist: "Michael Giacchino",
        canonicalTrack: "At Jurassic World's End Credits / Suite",
    }),
    Object.freeze({
        album: "Herman Wouk's War And Remembrance",
        track: "Remembrance",
        artist: "Bob Corbert",
        canonicalArtist: "Bob Cobert",
    }),
]);
const DEFAULT_TINT_HOSTS = Object.freeze([
    "streamingsoundtracks.com",
    "1980s.fm",
    "adagio.fm",
    "death.fm",
    "entranced.fm",
]);
const COVER_TINT_PATH = /^\/images\/cover\/(?:040\/)?[A-Za-z0-9][A-Za-z0-9._-]{0,159}\.(?:jpe?g|png|webp)$/i;

function cacheControl(browserSeconds, sharedSeconds = CACHE_SECONDS, staleSeconds = 86400) {
    return "public, max-age=" + browserSeconds + ", s-maxage=" + sharedSeconds
        + ", stale-while-revalidate=" + staleSeconds;
}
const WHITE_TINT = Object.freeze([255, 255, 255]);

function debugLoggingEnabled(env) {
    return /^(?:1|true|yes|on)$/i.test(String(env && env.BACKDROP_DEBUG_LOG || "").trim());
}

function debugRequestId() {
    debugRequestSequence = (debugRequestSequence + 1) % Number.MAX_SAFE_INTEGER;
    return process.pid + "-" + Date.now().toString(36) + "-" + debugRequestSequence.toString(36);
}

function safeDebugUrl(raw) {
    try {
        const url = new URL(String(raw));
        for (const key of ["api_key", "client_key"]) {
            if (url.searchParams.has(key)) url.searchParams.set(key, "[redacted]");
        }
        return url.href;
    } catch (error) {
        return "invalid-url";
    }
}

function debugLog(level, event, details = {}) {
    const context = debugLogContext.getStore() || {};
    if (!debugLoggingEnabled(context.env || process.env)) return;
    const entry = {
        timestamp: new Date().toISOString(),
        event,
        request_id: context.requestId || null,
        ...details,
    };
    const writer = level === "error" ? console.error
        : level === "warn" ? console.warn : console.log;
    writer("[backdrop] " + JSON.stringify(entry));
}

function debugRequestQuery(req) {
    const query = req && req.query && typeof req.query === "object" ? req.query : {};
    const result = {};
    for (const key of ["resolver_version", "album", "track", "title", "artist", "providers",
        "ratings", "media_hint", "art", "width", "height"]) {
        const value = query[key];
        if (typeof value === "string") result[key] = value.slice(0, 300);
        else if (Array.isArray(value)) result[key] = value.map((part) => String(part).slice(0, 300));
    }
    return result;
}
const FSK_LOGOS = Object.freeze({
    "0": "https://upload.wikimedia.org/wikipedia/commons/1/17/FSK_0.svg",
    "6": "https://upload.wikimedia.org/wikipedia/commons/b/b0/FSK_ab_6_logo.svg",
    "12": "https://upload.wikimedia.org/wikipedia/commons/6/6e/FSK_12.svg",
    "16": "https://upload.wikimedia.org/wikipedia/commons/3/30/FSK_16.svg",
    "18": "https://upload.wikimedia.org/wikipedia/commons/5/5d/FSK_18.svg",
});
const MPA_LOGOS = Object.freeze({
    "G": "https://upload.wikimedia.org/wikipedia/commons/4/4f/MPA_G_RATING.svg",
    "PG": "https://upload.wikimedia.org/wikipedia/commons/9/9a/MPA_PG_RATING.svg",
    "PG-13": "https://upload.wikimedia.org/wikipedia/commons/9/98/MPA_PG-13_RATING.svg",
    "R": "https://upload.wikimedia.org/wikipedia/commons/6/6b/MPA_R_RATING.svg",
    "NC-17": "https://upload.wikimedia.org/wikipedia/commons/c/c0/MPA_NC-17_RATING.svg",
});
const TV_PARENTAL_GUIDELINES_LOGOS = Object.freeze({
    "TV-Y": "https://upload.wikimedia.org/wikipedia/commons/2/25/TV-Y_icon.svg",
    "TV-Y7": "https://upload.wikimedia.org/wikipedia/commons/5/5a/TV-Y7_icon.svg",
    "TV-Y7-FV": "https://upload.wikimedia.org/wikipedia/commons/a/ac/TV-Y7-FV_icon.svg",
    "TV-G": "https://upload.wikimedia.org/wikipedia/commons/5/5e/TV-G_icon.svg",
    "TV-PG": "https://upload.wikimedia.org/wikipedia/commons/9/9a/TV-PG_icon.svg",
    "TV-14": "https://upload.wikimedia.org/wikipedia/commons/c/c3/TV-14_icon.svg",
    "TV-MA": "https://upload.wikimedia.org/wikipedia/commons/3/34/TV-MA_icon.svg",
});
const TV_CONTENT_DESCRIPTORS = Object.freeze({
    "TV-Y7": Object.freeze(["FV"]),
    "TV-Y7-FV": Object.freeze(["FV"]),
    "TV-PG": Object.freeze(["D", "L", "S", "V"]),
    "TV-14": Object.freeze(["D", "L", "S", "V"]),
    "TV-MA": Object.freeze(["L", "S", "V"]),
});

class ResolverError extends Error {
    constructor(code, status, message) {
        super(message || code);
        this.name = "ResolverError";
        this.code = code;
        this.status = status;
    }
}

function cleanMovieTitle(album) {
    const cleaned = unrotateTitleArticle(String(album || "")
        .replace(/\(\s*(?:video[\s-]*)?game\s*\)/gi, " ")
        .replace(/\(\s*((?:18|19|20|21)\d{2})\s+animated\s+(?:television\s+)?series\s*\)/gi,
            " ($1)")
        .replace(/\[\s*[^\]\r\n]{0,64}\bedition\s*\]/gi, " ")
        .replace(/\s*:\s*vol(?:ume)?\.?\s+(?:\d{1,3}|[ivxlcdm]+|one|two|three|four|five|six|seven|eight|nine|ten)\s*\(\s*chapters?\s+\d{1,3}(?:\s*[-–—]\s*\d{1,3})?\s*\)\s*$/gi, " ")
        .replace(/\(\s*vol(?:ume)?\.?\s+(?:\d{1,3}|[ivxlcdm]+|one|two|three|four|five|six|seven|eight|nine|ten)\s*\)/gi, " ")
        .replace(/\((?:(?:the\s+)?complete|original|music|motion|soundtrack|score|ost|deluxe|expanded|remaster)[^)]*\)/gi, " ")
        .replace(/\b(original motion picture soundtrack|music from the motion picture|original motion picture score|motion picture soundtrack|original soundtracks?|original scores?|the original scores?|soundtrack|ost)\b/gi, " ")
        .replace(/\s*[:\-–]\s*(?:the\s+)?symphonic\s+suite\s*$/i, " ")
        .replace(/[:\-–]\s*$/, "")
        .replace(/\s{2,}/g, " ").trim())
        .replace(/^more\s+music\s+from\s+/i, "")
        .replace(/\s*&\s*/g, " and ")
        .replace(/\s{2,}/g, " ").trim();
    // A few compilation albums use a marketing title rather than the screen
    // work's canonical title. Keep these explicit: stripping phrases such as
    // "The Magic of" generally would corrupt real movie titles.
    if (/^the magic of inspector morse$/i.test(cleaned)) return "Inspector Morse";
    return cleaned;
}

function tvSeasonIdentity(album) {
    const cleaned = cleanMovieTitle(album);
    const match = cleaned.match(
        /^(.+?)\s*[:\-–—]\s*(series|season|staffel)\s+([0-9]{1,2})\s*$/i);
    if (!match) return null;
    const title = cleanMovieTitle(match[1]);
    if (!title) return null;
    return { title, season: Number(match[3]) };
}

function tvBookSoundtrackIdentity(album) {
    const match = String(album || "").match(
        /^(.+?)\s*:\s*original\s+music\s+from\s+book\s+([0-9]{1,2}|[ivxlcdm]+|one|two|three|four|five|six|seven|eight|nine|ten)\s*$/i);
    if (!match) return null;
    const title = cleanMovieTitle(match[1]);
    if (!title) return null;
    return { title, book: match[2] };
}

function rotatedArticleCatalogVolumeTitle(album) {
    const value = String(album || "").trim();
    const match = value.match(
        /^(.+),\s*(The|A|An)\s*:\s*vol(?:ume)?\.?\s+(?:\d{1,3}|[ivxlcdm]+|one|two|three|four|five|six|seven|eight|nine|ten)\s*$/i);
    if (match) return cleanMovieTitle(match[2] + " " + match[1]);
    const trailingArticleMatch = value.match(
        /^(.+),\s*vol(?:ume)?\.?\s+(?:\d{1,3}|[ivxlcdm]+|one|two|three|four|five|six|seven|eight|nine|ten),\s*(The|A|An)\s*$/i);
    if (!trailingArticleMatch) return "";
    return cleanMovieTitle(trailingArticleMatch[2] + " " + trailingArticleMatch[1]);
}

function starTrekSeriesAlias(album) {
    const match = cleanMovieTitle(album).match(
        /^star trek\s*[,\-–—:]\s*(tos|tng|ds9|voy|ent|pic|snw|dis|dsc)\b/i);
    if (!match) return null;
    const aliases = {
        TOS: "Star Trek",
        TNG: "Star Trek: The Next Generation",
        DS9: "Star Trek: Deep Space Nine",
        VOY: "Star Trek: Voyager",
        ENT: "Star Trek: Enterprise",
        PIC: "Star Trek: Picard",
        SNW: "Star Trek: Strange New Worlds",
        DIS: "Star Trek: Discovery",
        DSC: "Star Trek: Discovery",
    };
    return aliases[match[1].toUpperCase()] || null;
}

function isTrackPrefixedMovieCompilation(title) {
    return /^the wings of a film$/i.test(title)
        || /^music for a darkened theatre,\s*vol\.\s*[12]$/i.test(title)
        || /^wielcy kompozytorzy filmowi\s*:\s*.+$/i.test(title)
        || /^the best of .+\s+(?:18|19|20|21)\d{2}\s*[-–—]\s*(?:18|19|20|21)\d{2}$/i.test(title);
}

function isTrackTitledGameCompilation(title) {
    return /^video games live(?:\s*(?::\s*level|,\s*vol(?:ume)?\.?)\s*\d+)?$/i.test(title)
        || /^essential games music collection(?:,\s*vol(?:ume)?\.?\s*\d+)?$/i.test(title);
}

function isTrackTitledTvCompilation(title) {
    return /^great british tv themes$/i.test(title)
        || /^television['’]s\s+greatest\s+hits\b/i.test(title);
}

function isExactTrackTitledScreenCompilation(title, artist = "") {
    // Frontiers is Goldsmith's film/TV anthology, but also the name of a game.
    // Require the credited composer before changing this ambiguous album's type.
    return (/^frontiers(?:\s*:\s*classic science fiction themes)?$/i.test(title)
            && normalizedTitle(normalizeArtistDisplay(artist)) === "jerrygoldsmith")
        || /^every note paints a picture$/i.test(title)
        || /^film music \(isham\)$/i.test(title)
        || /\bfilm music$/i.test(title)
        || /(?:^|:\s*)film music\s+(?:18|19|20|21)\d{2}\s*[-–—]\s*(?:18|19|20|21)\d{2}$/i.test(title)
        || /^sci[\s-]*fi['’]s\s+greatest\s+hits\b/i.test(title);
}

function isTrackTitledScreenCompilation(title, artist = "") {
    // Compilation titles commonly advertise "Themes From ..." or end in "Music
    // For Film", while each Track carries "Work - Cue". The prefix still has to
    // be an exact TMDB title, so these markers cannot turn an arbitrary cue
    // containing a dash into a fuzzy match. Some named screen-score anthology
    // series have no generic compilation marker; their tracks likewise carry the
    // work title and use the same strict provider match.
    return /\bthemes?\s+from\b/i.test(title)
        || /\bmusic\s+for\s+films?\s*$/i.test(title)
        || /^film music collection(?:\s*,?\s*vol(?:ume)?\.?\s*(?:\d{1,3}|[ivxlcdm]+|one|two|three|four|five|six|seven|eight|nine|ten))?$/i.test(title)
        || isExactTrackTitledScreenCompilation(title, artist);
}

function usesExactTrackPrefix(title, artist = "") {
    return isTrackTitledTvCompilation(title) || isTrackTitledScreenCompilation(title, artist);
}

function quotedFromScreenTitle(track) {
    const match = String(track || "").trim().match(
        /\(\s*from\s+(?:"([^"]+)"|“([^”]+)”)\s*\)\s*$/i);
    const title = match && cleanMovieTitle(match[1] || match[2]);
    return title || "";
}

function quotedOriginalMusicTitle(album) {
    const match = String(album || "").trim().match(
        /\(\s*original\s+music\s+from\s+(?:"([^"]+)"|“([^”]+)”)\s*\)\s*$/i);
    const title = match && cleanMovieTitle(match[1] || match[2]);
    return title || "";
}

function leadingThemeFromTitle(track) {
    const match = String(track || "").trim().match(/^themes?\s+from\s+(.+)$/i);
    const title = match && cleanMovieTitle(match[1]);
    return title || "";
}

function tvSeriesThemeTitle(track) {
    const match = String(track || "").trim().match(
        /^(.+?)\s+(?:tv|television)\s+series(?:\s+season\s+\d{1,2})?\s+themes?(?:\s*\((?:18|19|20|21)\d{2}\))?\s*$/i);
    const title = match && cleanMovieTitle(match[1]);
    return title || "";
}

function mainTitleThemeCandidates(album, track) {
    const match = String(track || "").trim().match(
        /^(.+?)\s+themes?\s*\(\s*main\s+title\s*\)\s*$/i);
    if (!match) return [];

    const fullTitle = cleanMovieTitle(match[1]);
    if (!fullTitle) return [];
    const candidates = [fullTitle];
    const separator = fullTitle.lastIndexOf(":");
    if (separator > 0) {
        const suffix = cleanMovieTitle(fullTitle.slice(separator + 1));
        if (suffix && normalizedTitle(suffix) !== normalizedTitle(fullTitle)) {
            candidates.push(suffix);
        }
    }

    // A cue prefix such as "Materia Primoris:" is not part of the screen work.
    // Prefer the longest candidate that is actually present in the album title;
    // this preserves genuine colon titles such as "Star Trek: Deep Space Nine".
    const albumWords = titleWords(cleanMovieTitle(album));
    const ranked = candidates.map((candidate) => ({
        candidate,
        inAlbum: containsWordSequence(albumWords, titleWords(candidate)),
    }));
    // Character cues such as "Gale's Theme (Main Title)" describe music within
    // the album's work, not a different screen title. Only let this track pattern
    // override the album when at least one candidate is corroborated by the album.
    if (!ranked.some((entry) => entry.inAlbum)) return [];
    return ranked.sort((left, right) => {
        return Number(right.inAlbum) - Number(left.inAlbum);
    }).map((entry) => entry.candidate);
}

function isClassicalSourceWork(track) {
    // A soundtrack can credit the composer of licensed concert music rather
    // than the screen work's original-score composer. Limit this exception to
    // conventional classical work names so an unrelated artist cannot validate
    // an arbitrary same-title movie or series.
    return /^(?:(?:piano|violin|viola|cello|flute|clarinet|oboe|bassoon|horn|string)\s+)?(?:sonata|concerto|symphony|quartet|quintet|sextet|trio|prelude|fugue|nocturne|etude|serenade|overture|requiem|mass)\b/i
        .test(String(track || "").trim());
}

function metadataResolutionFor(album, track, artist) {
    const values = { album, track, artist };
    return METADATA_RESOLUTIONS.find((entry) =>
        ["album", "track", "artist"].every((field) => {
            if (!entry[field]) return true;
            // A missing composer cannot safely disprove a known false positive.
            // Keep a different supplied composer eligible for normal resolution.
            if (field === "artist" && entry.suppress && !normalizedTitle(values.artist)) return true;
            const canonical = value => field === "album" ? unrotateTitleArticle(value) : value;
            return normalizedTitle(canonical(entry[field])) === normalizedTitle(canonical(values[field]));
        })) || null;
}

function trackPrefixCandidates(track) {
    const title = String(track || "").trim();
    if (!title) return [];

    // Some station metadata drops the spaced dash used by the compilation's
    // printed track list. Preserve the cheap unambiguous case, then fall back to
    // progressively shorter prefixes so the provider can validate the boundary.
    const separated = title.match(/^(.+?)\s+[-–—]\s+.+$/);
    if (separated) {
        const workTitle = cleanMovieTitle(separated[1]);
        return workTitle ? [workTitle] : [];
    }

    const words = title.match(/\S+/g) || [];
    const candidates = [];
    const seen = new Set();
    for (let end = words.length; end > 0 && candidates.length < MAX_TRACK_PREFIX_CANDIDATES; end--) {
        const candidate = cleanMovieTitle(words.slice(0, end).join(" "));
        const key = normalizedTitle(candidate);
        // Retain a very short title only when it is the complete track (for
        // example UFO); inferring a cue's work from a short prefix is unsafe.
        if (!key || (end < words.length && key.length < 4) || seen.has(key)) continue;
        seen.add(key);
        candidates.push(candidate);
    }
    return candidates;
}

function backdropTitleFor(album, track, artist = "") {
    const quotedAlbumTitle = quotedOriginalMusicTitle(album);
    if (quotedAlbumTitle) return quotedAlbumTitle;
    const normalizedAlbum = cleanMovieTitle(album);
    const seriesAlias = starTrekSeriesAlias(normalizedAlbum);
    if (seriesAlias) return seriesAlias;
    const seasonIdentity = tvSeasonIdentity(normalizedAlbum);
    if (seasonIdentity) return seasonIdentity.title;
    const bookIdentity = tvBookSoundtrackIdentity(album);
    if (bookIdentity) return bookIdentity.title;
    const quotedFromTitle = quotedFromScreenTitle(track);
    if (quotedFromTitle) return quotedFromTitle;
    const themeFromTitle = leadingThemeFromTitle(track);
    if (themeFromTitle) return themeFromTitle;
    const mainTitleThemeTitles = mainTitleThemeCandidates(album, track);
    if (mainTitleThemeTitles.length) return mainTitleThemeTitles[0];
    const tvThemeTitle = tvSeriesThemeTitle(track);
    if (tvThemeTitle) return tvThemeTitle;
    if (isExactTrackTitledScreenCompilation(normalizedAlbum, artist)) {
        const workTitle = cleanMovieTitle(track);
        if (workTitle) return workTitle;
    }
    if (usesExactTrackPrefix(normalizedAlbum, artist)) {
        const candidates = trackPrefixCandidates(track);
        if (candidates.length) return candidates[0];
    }
    if (isTrackTitledGameCompilation(normalizedAlbum)) {
        let workTitle = cleanMovieTitle(track)
            .replace(/\s+(?:symphonic\s+)?(?:suite|medley)\s*$/i, "").trim();
        const fromTitle = workTitle.match(/^.+?\s+from\s+(.+)$/i);
        if (fromTitle) workTitle = cleanMovieTitle(fromTitle[1]);
        if (workTitle) return workTitle;
    }
    if (isTrackPrefixedMovieCompilation(normalizedAlbum)) {
        const separator = String(track || "").indexOf(":");
        if (separator > 0) {
            const workTitle = cleanMovieTitle(String(track).slice(0, separator));
            if (workTitle) return workTitle;
        }
    }
    return normalizedAlbum;
}

function starTrekCatalogTitle(album) {
    // The catalogue adds film numbers omitted by these provider titles. Require
    // the matching subtitle so a contradictory number cannot select another film.
    const match = cleanMovieTitle(album).match(
        /^Star Trek\s+(I|VII|VIII|IX|X|1|7|8|9|10)\s*:\s*(.+?)(\s+\((?:18|19|20|21)\d{2}\))?$/i);
    if (!match) return "";
    const subtitles = {
        I: "The Motion Picture", 1: "The Motion Picture",
        VII: "Generations", 7: "Generations",
        VIII: "First Contact", 8: "First Contact",
        IX: "Insurrection", 9: "Insurrection",
        X: "Nemesis", 10: "Nemesis",
    };
    const subtitle = subtitles[match[1].toUpperCase()];
    if (normalizedTitle(match[2]) !== normalizedTitle(subtitle)) return "";
    return "Star Trek: " + subtitle + (match[3] || "");
}

function backdropTitleCandidatesFor(album, track, artist = "") {
    const quotedAlbumTitle = quotedOriginalMusicTitle(album);
    if (quotedAlbumTitle) return [quotedAlbumTitle];
    const normalizedAlbum = cleanMovieTitle(album);
    const episodeSubtitle = normalizedAlbum.match(
        /^.+?\s*:\s*episode\s+(?:\d{1,3}|[ivxlcdm]+)\s*[-–—]\s*(.+)$/i);
    const episodeTitle = episodeSubtitle && cleanMovieTitle(episodeSubtitle[1]);
    const quotedFromTitle = quotedFromScreenTitle(track);
    if (quotedFromTitle) return [quotedFromTitle];
    const themeFromTitle = leadingThemeFromTitle(track);
    if (themeFromTitle) return [themeFromTitle];
    const mainTitleThemeTitles = mainTitleThemeCandidates(album, track);
    if (mainTitleThemeTitles.length) return mainTitleThemeTitles;
    const tvThemeTitle = tvSeriesThemeTitle(track);
    if (tvThemeTitle) return [tvThemeTitle];
    if (isExactTrackTitledScreenCompilation(normalizedAlbum, artist)) {
        const workTitle = cleanMovieTitle(track);
        if (workTitle) {
            const candidates = [workTitle];
            const alternateTitle = workTitle.match(/^(.+?)\s+\([^()]{4,}\)$/);
            if (alternateTitle) {
                const primaryTitle = cleanMovieTitle(alternateTitle[1]);
                if (primaryTitle && normalizedTitle(primaryTitle) !== normalizedTitle(workTitle)) {
                    candidates.push(primaryTitle);
                }
            }
            return candidates;
        }
    }
    if (usesExactTrackPrefix(normalizedAlbum, artist)) {
        const candidates = trackPrefixCandidates(track);
        if (candidates.length) return candidates;
    }
    // SST catalogues multi-disc soundtrack releases as, for example,
    // "X-Files, The: Volume One" or "Young Indiana Jones Chronicles, Vol. 1,
    // The". Preserve the complete title as the first exact candidate, then let
    // the provider validate the underlying work. The rotated-article
    // requirement keeps genuine screen titles ending in "Volume One" intact.
    const catalogVolumeTitle = rotatedArticleCatalogVolumeTitle(album);
    if (catalogVolumeTitle
            && normalizedTitle(catalogVolumeTitle) !== normalizedTitle(normalizedAlbum)) {
        return [normalizedAlbum, catalogVolumeTitle];
    }
    const starTrekTitle = starTrekCatalogTitle(normalizedAlbum);
    if (starTrekTitle) return [normalizedAlbum, starTrekTitle];
    // Soundtrack catalogues often retain a franchise/episode prefix that the
    // screen database omits (for example "Star Wars: Episode V - The Empire
    // Strikes Back"). Keep the complete album title first, then try the exact
    // episode subtitle; provider matching and composer validation still apply.
    if (episodeTitle && normalizedTitle(episodeTitle) !== normalizedTitle(normalizedAlbum)) {
        return [normalizedAlbum, episodeTitle];
    }
    return [backdropTitleFor(album, track, artist)];
}

function mediaHintForAlbum(album, artist = "") {
    const title = String(album || "");
    const cleanedTitle = cleanMovieTitle(title);
    if (/\(\s*(?:video[\s-]*)?game\s*\)/i.test(title)) return "game";
    if (starTrekSeriesAlias(cleanedTitle)) return "tv";
    if (starTrekCatalogTitle(cleanedTitle)) return "movie";
    if (tvSeasonIdentity(cleanedTitle)) return "tv";
    if (tvBookSoundtrackIdentity(title)) return "tv";
    if (/\banimated\s+(?:television\s+)?series\b/i.test(title)) return "tv";
    if (isTrackTitledTvCompilation(cleanedTitle)) return "tv";
    if (isTrackTitledScreenCompilation(cleanedTitle, artist)) return "screen";
    if (isTrackTitledGameCompilation(cleanedTitle)) return "game";
    if (isTrackPrefixedMovieCompilation(cleanedTitle)) return "movie";
    if (/\b(?:original\s+)?video\s+game\s+(?:soundtrack|score)\b/i.test(title)
            || /\b(?:soundtrack|music|score)\s+(?:from|to)\s+the\s+(?:video\s+)?game\b/i.test(title)
            || /\boriginal\s+game\s+(?:soundtrack|score)\b/i.test(title)) return "game";
    if (/\b(?:television|tv\s+(?:series|show))\s+(?:soundtrack|score)\b/i.test(title)
            || /\b(?:soundtrack|music|score)\s+from\s+the\s+(?:television|tv\s+(?:series|show))\b/i.test(title)) return "tv";
    if (/\b(?:motion\s+picture|film)\s+(?:soundtrack|score)\b/i.test(title)
            || /\b(?:soundtrack|music|score)\s+from\s+the\s+(?:motion\s+picture|film)\b/i.test(title)) return "movie";
    return "auto";
}

function unrotateTitleArticle(title) {
    return String(title || "")
        .replace(/^(.+),\s*more\s+music\s+from$/i, "More music from $1")
        .replace(/^(.+),\s*back\s+to$/i, "Back to $1")
        .replace(
        /^(.+),\s*(The|A|An)(\s+\((?:18|19|20|21)\d{2}\))?(\s*[:\-–—]\s*.+)?$/i,
        "$2 $1$3$4");
}

function decodeMetadataText(value) {
    if (value === null || value === undefined) return "";
    if (!["string", "number", "boolean"].includes(typeof value)) return "";
    return he.decode(String(value), { isAttributeValue: false, strict: false }).trim();
}

function normalizeArtistDisplay(artist) {
    const value = unrotateTitleArticle(artist);
    // A simple catalogued surname/given-name pair is one person's credit.
    // Keep comma-separated full names, aliases and combined credits intact.
    return value.replace(
        /^((?:\p{Ll}[\p{L}\p{M}'’.-]*\s+)*\p{Lu}[\p{L}\p{M}'’.-]*),\s*(\p{Lu}[\p{L}\p{M}'’.-]*)$/u,
        "$2 $1");
}

function normalizedTrackMetadata(album, track, artist) {
    const decodedAlbum = decodeMetadataText(album);
    const decodedTrack = decodeMetadataText(track);
    const decodedArtist = decodeMetadataText(artist);
    const correction = TRACK_METADATA_CORRECTIONS.find((entry) =>
        normalizedTitle(entry.album) === normalizedTitle(decodedAlbum)
            && normalizedTitle(entry.track) === normalizedTitle(decodedTrack)
            && normalizedTitle(entry.artist) === normalizedTitle(decodedArtist));
    return {
        album: unrotateTitleArticle(decodedAlbum),
        track: correction && correction.canonicalTrack || decodedTrack,
        artist: normalizeArtistDisplay(correction && correction.canonicalArtist || decodedArtist),
    };
}

function normalizedTitle(title) {
    return String(title || "")
        .normalize("NFKD").replace(/\p{M}/gu, "")
        .replace(/&/g, " and ")
        .toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function mediaType(media) {
    return media && media.media_type === "tv" ? "tv" : "movie";
}

function mediaTitle(media) {
    return mediaType(media) === "tv"
        ? (media && (media.name || media.original_name))
        : (media && (media.title || media.original_title));
}

function exactPersonMatches(results, artist) {
    const wanted = normalizedTitle(artist);
    if (!wanted) return [];
    const matches = new Map();
    for (const person of Array.isArray(results) ? results : []) {
        const id = Number(person && person.id);
        if (!Number.isSafeInteger(id) || id <= 0
                || normalizedTitle(person && person.name) !== wanted) continue;
        if (!matches.has(id)) matches.set(id, person);
    }
    return Array.from(matches.values());
}

function pickExactPerson(results, artist) {
    const matches = exactPersonMatches(results, artist);
    if (matches.length === 1) return matches[0];
    const soundMatches = matches.filter((person) =>
        person && person.known_for_department === "Sound");
    return soundMatches.length === 1 ? soundMatches[0] : null;
}

function titleWords(value) {
    return String(value || "").normalize("NFKD").replace(/\p{M}/gu, "")
        .toLowerCase().match(/[a-z0-9]+/g) || [];
}

function normalizedTitleIdentity(value) {
    const words = titleWords(value);
    const identity = /^(?:a|an|the)$/.test(words[0] || "") && words.length > 1
        ? words.slice(1) : words;
    return identity.join("");
}

function containsWordSequence(words, sequence) {
    if (!sequence.length || sequence.length > words.length) return false;
    for (let start = 0; start <= words.length - sequence.length; start++) {
        if (sequence.every((word, index) => words[start + index] === word)) return true;
    }
    return false;
}

function titleWordSequences(value) {
    const words = titleWords(value);
    if (/^(?:a|an|the)$/.test(words[0] || "") && words.length > 1) {
        return [words, words.slice(1)];
    }
    return [words];
}

function composerCreditTitleSequences(value) {
    const full = titleWordSequences(value);
    const subtitle = String(value || "").match(/^(.+?)\s*:\s*.+$/);
    const base = subtitle ? titleWordSequences(subtitle[1]) : [];
    return { full, base };
}

function containsComposerTitleSequence(albumWords, sequence) {
    if (containsWordSequence(albumWords, sequence)) return true;

    // Catalogs disagree about spacing in romanized titles (for example
    // "Taegukgi" versus "Tae Guk Gi"). Only bridge that tokenization gap for
    // a multi-word provider title of useful length; the surrounding composer
    // identity, job and unique-credit checks remain mandatory.
    if (sequence.length < 2) return false;
    const compactSequence = sequence.join("");
    if (compactSequence.length < 6) return false;
    for (let start = 0; start < albumWords.length; start++) {
        let compactAlbum = "";
        for (let end = start; end < albumWords.length; end++) {
            compactAlbum += albumWords[end];
            if (compactAlbum === compactSequence) return true;
            if (compactAlbum.length >= compactSequence.length) break;
        }
    }
    return false;
}

function equalsComposerBaseTitle(albumWords, sequence) {
    // Subtitle omission is safe only when the complete album is the provider's
    // multi-word base title. An album carrying its own distinguishing subtitle
    // (for example Star Wars: Episode IV) must not also match every later
    // Star Wars colon title in the same composer's credits.
    if (sequence.length < 2) return false;
    const compactSequence = sequence.join("");
    if (compactSequence.length < 6) return false;
    const albumSequences = /^(?:a|an|the)$/.test(albumWords[0] || "") && albumWords.length > 1
        ? [albumWords, albumWords.slice(1)] : [albumWords];
    return albumSequences.some((words) => words.join("") === compactSequence);
}

function isSoundtrackWriterJob(job) {
    // Musical soundtracks can name a songwriter rather than the underscore
    // composer (Cinderella credits Mack David for Songs and Lyricist). Keep
    // this limited to explicit writing jobs, rather than any music/sound crew.
    return job === "Original Music Composer" || job === "Songs" || job === "Lyricist";
}

function pickComposerCredit(combinedCredits, album) {
    const albumWords = titleWords(album);
    const matches = new Map();
    for (const credit of Array.isArray(combinedCredits && combinedCredits.crew)
        ? combinedCredits.crew : []) {
        const id = Number(credit && credit.id);
        if (!credit || !isSoundtrackWriterJob(credit.job)
                || (credit.media_type !== "movie" && credit.media_type !== "tv")
                || !Number.isSafeInteger(id) || id <= 0) continue;
        const title = mediaTitle(credit);
        const titleSequences = composerCreditTitleSequences(title);
        const fullSequences = titleSequences.full.filter((words) =>
            normalizedTitle(words.join(" ")).length >= 4);
        const baseSequences = titleSequences.base.filter((words) =>
            normalizedTitle(words.join(" ")).length >= 4);
        // Reject tiny one-word titles such as Up, It, Her, or Us. Even with a verified
        // composer they are too weak to infer safely from a soundtrack-album phrase.
        if (!fullSequences.some((words) => containsComposerTitleSequence(albumWords, words))
                && !baseSequences.some((words) => equalsComposerBaseTitle(albumWords, words))) continue;
        const key = credit.media_type + ":" + id;
        if (!matches.has(key)) matches.set(key, credit);
    }
    return matches.size === 1 ? matches.values().next().value : null;
}

function pickMediaMatch(results, query, wantedType, preferMovieOnTypeTie = false) {
    const wanted = normalizedTitle(query);
    const wantedIdentity = normalizedTitleIdentity(query);
    let exact = null;
    const exactMatches = [];
    let withBackdrop = null;
    let first = null;
    for (const media of Array.isArray(results) ? results : []) {
        if (!media || (media.media_type && media.media_type !== "movie"
                && media.media_type !== "tv")) continue;
        if ((wantedType === "movie" || wantedType === "tv")
                && mediaType(media) !== wantedType) continue;
        if (!first) first = media;
        const titles = mediaType(media) === "tv"
            ? [media.name, media.original_name] : [media.title, media.original_title];
        if (titles.some((title) => normalizedTitle(title) === wanted
                || normalizedTitleIdentity(title) === wantedIdentity)) {
            if (!exact) exact = media;
            if (!exactMatches.some((candidate) => candidate.id === media.id
                    && mediaType(candidate) === mediaType(media))) exactMatches.push(media);
        }
        if (!withBackdrop && media.backdrop_path) withBackdrop = media;
    }
    let preferredExact = exact;
    if (preferMovieOnTypeTie && !wantedType && exactMatches.length > 1) {
        const exactMovies = exactMatches.filter((media) => mediaType(media) === "movie");
        const exactShows = exactMatches.filter((media) => mediaType(media) === "tv");
        // Soundtrack albums without an explicit TV marker are film-oriented by
        // default. TMDB's popularity ordering can otherwise put a namesake TV
        // series ahead of the exact film. A positive composer credit can still
        // replace this provisional choice later in the resolver.
        if (exactMovies.length === 1 && exactShows.length) preferredExact = exactMovies[0];
    }
    return { media: preferredExact || withBackdrop || first || null,
        exact: !!preferredExact, exactMatches };
}

function pickMedia(results, query, wantedType) {
    return pickMediaMatch(results, query, wantedType).media;
}

// Kept as an export alias for callers written against the original movie-only resolver.
function pickMovie(results, query) {
    return pickMedia(results, query);
}

function tintFromMeans(means) {
    const rgb = Array.from(means || []).slice(0, 3).map(Number);
    if (rgb.length !== 3 || rgb.some((value) => !Number.isFinite(value))) return [...WHITE_TINT];
    const max = Math.max(...rgb);
    if (max < 255 * 0.02) return [...WHITE_TINT];
    const scale = 255 / max;
    return rgb.map((value) => {
        const normalized = Math.max(0, Math.min(255, value * scale));
        return Math.round(normalized + (255 - normalized) * 0.35);
    });
}

function allowedOrigins(env) {
    return new Set(String(env.BACKDROP_ALLOWED_ORIGINS || DEFAULT_ORIGIN)
        .split(",").map((origin) => origin.trim()).filter(Boolean));
}

function allowedTintHosts(env) {
    return new Set(String(env.TINT_ALLOWED_HOSTS || DEFAULT_TINT_HOSTS.join(","))
        .split(",").map((host) => host.trim().toLowerCase()).filter(Boolean));
}

function trustedCoverTintUrl(raw, env = process.env) {
    if (typeof raw !== "string" || !raw || raw.length > MAX_TINT_URL_LENGTH
            || /[\u0000-\u001F\u007F]/.test(raw)) return "";
    try {
        const url = new URL(raw);
        const host = url.hostname.toLowerCase();
        if (url.protocol !== "https:" || (url.port && url.port !== "443")
                || url.username || url.password || url.search || url.hash
                || !allowedTintHosts(env).has(host) || !COVER_TINT_PATH.test(url.pathname)) return "";
        return url.href;
    } catch (error) {
        return "";
    }
}

function queryValue(value) {
    return Array.isArray(value) ? value[0] : value;
}

function requestQueryValue(req, name) {
    const query = req && req.query && typeof req.query === "object" ? req.query : {};
    const fallback = queryValue(query[name]);
    // Some server adapters expose form-encoded spaces as plus signs after discarding the raw query.
    const decodedFallback = typeof fallback === "string" ? fallback.replace(/\+/g, " ") : fallback;
    if (!req || typeof req.url !== "string" || !req.url.includes("?")) return decodedFallback;
    try {
        const params = new URL(req.url, "http://localhost").searchParams;
        return params.has(name) ? params.get(name) : decodedFallback;
    } catch (error) {
        return decodedFallback;
    }
}

function requestedProviders(value) {
    const raw = typeof value === "string" && value ? value : "fanart,tmdb,tvmaze,steamgriddb";
    const providers = raw.split(",").map((entry) => entry.trim().toLowerCase());
    if (!providers.length || providers.some((entry) =>
        !["fanart", "tmdb", "tvmaze", "steamgriddb"].includes(entry))) {
        throw new ResolverError("invalid_providers", 400,
            "providers must contain fanart, tmdb, tvmaze, and/or steamgriddb");
    }
    return [...new Set(providers)];
}

function requestedRatings(value) {
    if (value === undefined || value === null || value === "") return [];
    if (typeof value !== "string") {
        throw new ResolverError("invalid_ratings", 400, "ratings must contain DE and/or US");
    }
    const countries = value.split(",").map((entry) => entry.trim().toUpperCase());
    if (!countries.length || countries.some((entry) => !["DE", "US"].includes(entry))) {
        throw new ResolverError("invalid_ratings", 400, "ratings must contain DE and/or US");
    }
    return [...new Set(countries)];
}

function requestedArt(value) {
    if (value === undefined || value === null || value === "" || value === "1") return true;
    if (value === "0") return false;
    throw new ResolverError("invalid_art", 400, "art must be 0 or 1");
}

// Physical render pixels, including devicePixelRatio on the web. Both dimensions
// are optional together; an absent hint preserves the existing HD selection.
function requestedViewport(width, height) {
    if (width === undefined && height === undefined) return null;
    const dimension = value => typeof value === "string" && /^[1-9][0-9]{0,3}$/.test(value)
        && Number(value) <= 8192;
    if (!dimension(width) || !dimension(height))
        throw new ResolverError("invalid_viewport", 400, "width and height must be integers from 1 to 8192");
    return { width: Number(width), height: Number(height) };
}

function requestedMediaHint(value) {
    const hint = typeof value === "string" && value ? value.trim().toLowerCase() : "auto";
    if (!["auto", "screen", "movie", "tv", "game"].includes(hint)) {
        throw new ResolverError("invalid_media_hint", 400,
            "media_hint must be auto, screen, movie, tv, or game");
    }
    return hint;
}

function configuredMediaHint(query, requestHint, env) {
    if (requestHint !== "auto") return requestHint;
    const raw = String(env.BACKDROP_MEDIA_OVERRIDES || "").trim();
    if (!raw) return "auto";
    let overrides;
    try {
        overrides = JSON.parse(raw);
    } catch (error) {
        throw new ResolverError("resolver_not_configured", 503,
            "BACKDROP_MEDIA_OVERRIDES must be a JSON object");
    }
    if (!overrides || Array.isArray(overrides) || typeof overrides !== "object") {
        throw new ResolverError("resolver_not_configured", 503,
            "BACKDROP_MEDIA_OVERRIDES must be a JSON object");
    }
    const wanted = normalizedTitle(query);
    const entry = Object.entries(overrides).find(([title]) => normalizedTitle(title) === wanted);
    if (!entry) return "auto";
    const hint = String(entry[1] || "").toLowerCase();
    if (!["screen", "movie", "tv", "game"].includes(hint)) {
        throw new ResolverError("resolver_not_configured", 503,
            "BACKDROP_MEDIA_OVERRIDES values must be screen, movie, tv, or game");
    }
    return hint;
}

async function fetchJson(fetchImpl, url, init, provider) {
    const timing = diagnostics.span("provider." + provider, url);
    const startedAt = Date.now();
    const loggedUrl = safeDebugUrl(url);
    debugLog("info", "provider.request", { provider, url: loggedUrl });
    let response;
    try {
        response = await fetchImpl(url, {
            ...init,
            signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
        });
    } catch (error) {
        timing.finish("error");
        debugLog("warn", "provider.failure", {
            provider,
            url: loggedUrl,
            duration_ms: Date.now() - startedAt,
            error_name: error && error.name || "Error",
            error_message: error && error.message || "request failed",
        });
        throw new ResolverError(provider + "_unavailable", 502, provider + " request failed");
    }
    debugLog("info", "provider.response", {
        provider,
        url: loggedUrl,
        status: response.status,
        duration_ms: Date.now() - startedAt,
    });
    timing.headers(response.status);
    timing.finish();
    if (response.status === 401 || response.status === 403) {
        if (provider === "fanart") {
            const hint = url.searchParams.has("client_key")
                ? `fanart.tv rejected the personal key (HTTP ${response.status}). Retrying without it; check or clear the key in provider settings.`
                : `fanart.tv authentication failed (HTTP ${response.status}). Check the server API key; trying the next artwork provider.`;
            timing.finish(undefined, hint);
            debugLog("warn", "provider.authentication", { provider, url: loggedUrl, status: response.status, hint });
        }
        throw new ResolverError(provider + "_authentication", 502, provider + " rejected the configured key");
    }
    if (response.status === 429 || response.status >= 500) {
        throw new ResolverError(provider + "_unavailable", 502, provider + " is temporarily unavailable");
    }
    if (!response.ok) {
        throw new ResolverError(provider + "_response", 502, provider + " returned HTTP " + response.status);
    }
    try {
        const body = await response.json();
        timing.finish();
        return body;
    } catch (error) {
        timing.finish("invalid_json");
        debugLog("warn", "provider.invalid_json", {
            provider,
            url: loggedUrl,
            status: response.status,
            duration_ms: Date.now() - startedAt,
        });
        throw new ResolverError(provider + "_response", 502, provider + " returned invalid JSON");
    }
}

function tmdbRequest(url, env) {
    let token = String(env.TMDB_READ_TOKEN || env.TMDB_API_TOKEN || "").trim();
    let key = String(env.TMDB_API_KEY || "").trim();
    // The former browser setting accepted either TMDB credential in one field.
    // Preserve that compatibility for existing deployments that stored a v4 Read
    // Access Token under TMDB_API_KEY before TMDB_READ_TOKEN was introduced.
    if (!token && (key.includes(".") || /^eyJ/.test(key))) {
        token = key;
        key = "";
    }
    if (!token && !key) {
        throw new ResolverError("resolver_not_configured", 503, "TMDB server credential is missing");
    }
    if (!token) url.searchParams.set("api_key", key);
    const headers = { "Accept": "application/json" };
    if (token) headers.Authorization = "Bearer " + token;
    return { headers };
}

async function searchTmdb(fetchImpl, query, env, wantedType, preferMovieOnTypeTie = false) {
    // SST appends a release year to some otherwise ambiguous album titles. TMDB
    // does not reliably find a title when that year remains inside `query`, so
    // carry it in the dedicated movie and TV filters. Those two searches run in
    // parallel; undated titles need only TMDB's single multi-search request.
    const datedTitle = String(query || "").match(
        /^(.*?)\s*\(((?:18|19|20|21)\d{2})\)\s*$/);
    const searchTitle = datedTitle ? datedTitle[1].trim() : query;
    const searches = datedTitle ? [
        { type: "movie", yearParam: "primary_release_year" },
        { type: "tv", yearParam: "first_air_date_year" },
    ] : [{ type: "multi", yearParam: "" }];
    const settled = await Promise.all(searches.map(async (search) => {
        const url = new URL("https://api.themoviedb.org/3/search/" + search.type);
        url.searchParams.set("include_adult", "false");
        url.searchParams.set("query", searchTitle);
        if (search.yearParam) url.searchParams.set(search.yearParam, datedTitle[2]);
        try {
            const body = await fetchJson(fetchImpl, url, tmdbRequest(url, env), "tmdb");
            return { type: search.type, results: Array.isArray(body && body.results) ? body.results : [] };
        } catch (error) {
            return { type: search.type, error };
        }
    }));
    const successes = settled.filter((result) => !result.error);
    if (!successes.length) throw settled[0].error;
    const results = successes.flatMap((result) => result.results.map((media) =>
        media && !media.media_type && result.type !== "multi"
            ? { ...media, media_type: result.type } : media));
    return pickMediaMatch(results, searchTitle, wantedType, preferMovieOnTypeTie);
}

async function searchTmdbPerson(fetchImpl, artist, album, env) {
    const url = new URL("https://api.themoviedb.org/3/search/person");
    url.searchParams.set("include_adult", "false");
    url.searchParams.set("query", artist);
    const body = await fetchJson(fetchImpl, url, tmdbRequest(url, env), "tmdb");
    const person = pickExactPerson(body && body.results, artist);
    if (person) return { person, credit: null };

    // Names are not identities. If several exact-name composers exist, resolve the
    // person and work together by checking each Sound person's credits against the
    // album-derived screen title. Every lookup must complete and exactly one may
    // match; otherwise the result remains deliberately ambiguous.
    const soundMatches = exactPersonMatches(body && body.results, artist).filter((candidate) =>
        candidate && candidate.known_for_department === "Sound");
    if (soundMatches.length < 2) return { person: null, credit: null };
    const credits = await Promise.all(soundMatches.map(async (candidate) => ({
        person: candidate,
        credit: await composerCreditForAlbum(fetchImpl, candidate, album, env),
    })));
    const credited = credits.filter((candidate) => candidate.credit);
    return credited.length === 1 ? credited[0] : { person: null, credit: null };
}

async function composerCreditForAlbum(fetchImpl, person, album, env) {
    if (!person) return null;
    const url = new URL("https://api.themoviedb.org/3/person/"
        + encodeURIComponent(person.id) + "/combined_credits");
    const body = await fetchJson(fetchImpl, url, tmdbRequest(url, env), "tmdb");
    return pickComposerCredit(body, album);
}

async function screenComposerIds(fetchImpl, media, env) {
    const type = mediaType(media);
    const url = new URL("https://api.themoviedb.org/3/" + type + "/"
        + encodeURIComponent(media.id) + (type === "tv" ? "/aggregate_credits" : "/credits"));
    const body = await fetchJson(fetchImpl, url, tmdbRequest(url, env), "tmdb");
    return new Set((Array.isArray(body && body.crew) ? body.crew : [])
        .filter((credit) => credit && (isSoundtrackWriterJob(credit.job)
            || (Array.isArray(credit.jobs) && credit.jobs.some((job) =>
                job && isSoundtrackWriterJob(job.job)))))
        .map((credit) => Number(credit.id))
        .filter((id) => Number.isSafeInteger(id) && id > 0));
}

function steamGridDbRequest(env) {
    const key = String(env.STEAMGRIDDB_API_KEY || "").trim();
    if (!key) {
        throw new ResolverError("resolver_not_configured", 503,
            "SteamGridDB server credential is missing");
    }
    return { headers: { "Accept": "application/json", "Authorization": "Bearer " + key } };
}

function gameReleaseYear(game) {
    const seconds = Number(game && game.release_date);
    if (!Number.isFinite(seconds) || seconds <= 0) return null;
    const date = new Date(seconds * 1000);
    return Number.isNaN(date.valueOf()) ? null : date.getUTCFullYear();
}

function normalizedTitleWords(title) {
    return String(title || "")
        .normalize("NFKD").replace(/\p{M}/gu, "")
        .toLowerCase().match(/[a-z0-9]+/g) || [];
}

function normalizedGameCatalogTitle(title) {
    // SteamGridDB retains the publisher's branding in titles such as
    // "Sid Meier's Civilization IV", while soundtrack track lists commonly omit it.
    // Ignore only that complete leading brand and keep the remainder exact.
    const words = normalizedTitleWords(title);
    if (words[0] === "sid" && words[1] === "meier" && words[2] === "s") {
        return normalizedTitle(words.slice(3).join(" "));
    }
    return normalizedTitle(title);
}

function pickGame(results, query, options = {}) {
    const datedTitle = String(query || "").match(/^(.*?)\s*\(((?:18|19|20|21)\d{2})\)\s*$/);
    const searchTitle = datedTitle ? datedTitle[1].trim() : query;
    const wanted = normalizedGameCatalogTitle(searchTitle);
    const valid = (Array.isArray(results) ? results : []).filter((game) => game
        && Number.isSafeInteger(Number(game.id)) && Number(game.id) > 0
        && normalizedTitle(game.name));
    const exact = valid.filter((game) => normalizedGameCatalogTitle(game.name) === wanted);
    if (datedTitle) {
        const wantedYear = Number(datedTitle[2]);
        const sameYear = exact.find((game) => gameReleaseYear(game) === wantedYear);
        if (sameYear) return sameYear;
    }
    if (exact.length) return exact.find((game) => game.verified) || exact[0];

    // Some explicit DLC packs have no separate SGDB entry, but their search result
    // still contains the exact base game. Only accept that result for a colon-
    // separated title ending in "Pack"; arbitrary subtitles must remain exact.
    const packBaseTitle = baseGamePackTitle(searchTitle);
    if (packBaseTitle) {
        const baseWanted = normalizedGameCatalogTitle(packBaseTitle);
        const baseExact = valid.filter((game) =>
            normalizedGameCatalogTitle(game.name) === baseWanted);
        if (baseExact.length) return baseExact.find((game) => game.verified) || baseExact[0];
    }

    // Compilation track lists sometimes use a franchise shorthand while SGDB
    // stores the first game under a subtitle (for example "Phoenix Wright" vs.
    // "Phoenix Wright: Ace Attorney"). Only allow this for an explicitly
    // track-titled game compilation, require at least two whole leading words,
    // and choose the shortest verified extension as the representative game.
    if (!options.allowPrefix) return null;
    const wantedWords = normalizedTitleWords(searchTitle);
    if (wantedWords.length < 2) return null;
    const prefixed = valid.filter((game) => {
        const words = normalizedTitleWords(game.name);
        return words.length > wantedWords.length
            && wantedWords.every((word, index) => words[index] === word);
    });
    prefixed.sort((left, right) => Number(!!right.verified) - Number(!!left.verified)
        || normalizedTitleWords(left.name).length - normalizedTitleWords(right.name).length
        || normalizedTitle(left.name).length - normalizedTitle(right.name).length);
    return prefixed[0] || null;
}

async function searchSteamGridDb(fetchImpl, query, env, options = {}) {
    const datedTitle = String(query || "").match(/^(.*?)\s*\(((?:18|19|20|21)\d{2})\)\s*$/);
    const searchTitle = datedTitle ? datedTitle[1].trim() : query;
    const search = async (title) => {
        const url = new URL("https://www.steamgriddb.com/api/v2/search/autocomplete/"
            + encodeURIComponent(title));
        return fetchJson(fetchImpl, url, steamGridDbRequest(env), "steamgriddb");
    };
    const body = await search(searchTitle);
    let game = pickGame(body && body.data, query, options);
    // cleanMovieTitle normalizes ampersands to "and" so TMDB and provider-title
    // comparisons agree. SteamGridDB autocomplete is spelling-sensitive, however:
    // some exact entries appear only when the symbolic form is queried. Retry only
    // after a successful exact miss; pickGame still requires the same normalized
    // title, so a looser autocomplete result can never become a fuzzy match.
    const ampersandTitle = String(searchTitle).replace(/\band\b/gi, "&");
    if (!game && ampersandTitle !== searchTitle) {
        try {
            const ampersandBody = await search(ampersandTitle);
            game = pickGame(ampersandBody && ampersandBody.data, query, options);
        } catch (error) {
            // The primary lookup completed successfully; an optional spelling retry
            // must not turn its cacheable miss into a provider outage.
        }
    }
    return { game, exact: !!game };
}

function baseGameTitle(query) {
    const undated = String(query || "").replace(
        /\s*\((?:18|19|20|21)\d{2}\)\s*$/, "").trim();
    const separator = undated.indexOf(":");
    if (separator < 0) return "";
    const base = undated.slice(0, separator).trim();
    return normalizedTitle(base).length >= 4 ? base : "";
}

function baseGamePackTitle(query) {
    const undated = String(query || "").replace(
        /\s*\((?:18|19|20|21)\d{2}\)\s*$/, "").trim();
    return /:\s*.+\bpack\s*$/i.test(undated) ? baseGameTitle(undated) : "";
}

function trustedSteamGridDbUrl(raw, kind) {
    try {
        const url = new URL(String(raw || ""));
        const allowedPath = kind === "thumb"
            ? /^\/(?:hero_thumb|thumb|file\/sgdb-cdn\/(?:hero_thumb|thumb))\//
            : kind === "grid"
                ? /^\/(?:grid|file\/sgdb-cdn\/grid)\//
                : kind === "logo"
                    ? /^\/(?:logo|file\/sgdb-cdn\/logo)\//
                    : /^\/(?:hero|file\/sgdb-cdn\/hero)\//;
        const allowedExtension = kind === "logo" ? /\.(?:png|webp)$/i : /\.(?:jpe?g|png|webp)$/i;
        if (url.protocol !== "https:" || url.hostname.toLowerCase() !== "cdn2.steamgriddb.com"
                || url.username || url.password || url.search || url.hash
                || !allowedPath.test(url.pathname)
                || !allowedExtension.test(url.pathname)) return "";
        return url.href;
    } catch (error) {
        return "";
    }
}

async function steamGridDbHero(fetchImpl, game, env) {
    if (!game) return null;
    const url = new URL("https://www.steamgriddb.com/api/v2/heroes/game/"
        + encodeURIComponent(game.id));
    url.searchParams.set("mimes", "image/jpeg,image/png,image/webp");
    url.searchParams.set("types", "static");
    // Material heroes can be mostly empty branding templates rather than usable
    // scene art. Backdrops need SteamGridDB's regular full-art treatment.
    url.searchParams.set("styles", "alternate");
    url.searchParams.set("nsfw", "false");
    url.searchParams.set("humor", "false");
    url.searchParams.set("epilepsy", "false");
    const body = await fetchJson(fetchImpl, url, steamGridDbRequest(env), "steamgriddb");
    const candidates = Array.isArray(body && body.data) ? body.data.slice() : [];
    candidates.sort((a, b) => (Number(b && b.score) || 0) - (Number(a && a.score) || 0)
        || (Number(b && b.upvotes) || 0) - (Number(a && a.upvotes) || 0)
        || (Number(b && b.width) || 0) - (Number(a && a.width) || 0));
    for (const candidate of candidates) {
        // Keep compatibility with old API payloads that omitted style, while still
        // defending against a provider response that ignores the requested filter.
        if (candidate && candidate.style && candidate.style !== "alternate") continue;
        const hero = trustedSteamGridDbUrl(candidate && candidate.url, "hero");
        if (!hero) continue;
        return {
            urls: [...new Set(candidates.filter(c => c && (!c.style || c.style === "alternate"))
                .map(c => trustedSteamGridDbUrl(c.url, "hero")).filter(Boolean))].slice(0, 50),
            url: hero,
            preview: trustedSteamGridDbUrl(candidate && candidate.thumb, "thumb") || hero,
        };
    }
    return null;
}

async function steamGridDbGrid(fetchImpl, game, env) {
    if (!game) return null;
    const url = new URL("https://www.steamgriddb.com/api/v2/grids/game/"
        + encodeURIComponent(game.id));
    url.searchParams.set("dimensions", "600x900,342x482,660x930");
    url.searchParams.set("mimes", "image/jpeg,image/png,image/webp");
    url.searchParams.set("types", "static");
    url.searchParams.set("nsfw", "false");
    url.searchParams.set("humor", "false");
    url.searchParams.set("epilepsy", "false");
    const body = await fetchJson(fetchImpl, url, steamGridDbRequest(env), "steamgriddb");
    const candidates = Array.isArray(body && body.data) ? body.data.slice() : [];
    candidates.sort((a, b) => (Number(b && b.score) || 0) - (Number(a && a.score) || 0)
        || (Number(b && b.upvotes) || 0) - (Number(a && a.upvotes) || 0)
        || (Number(b && b.height) || 0) - (Number(a && a.height) || 0));
    for (const candidate of candidates) {
        const width = Number(candidate && candidate.width);
        const height = Number(candidate && candidate.height);
        if (width > 0 && height > 0 && height <= width) continue;
        const grid = trustedSteamGridDbUrl(candidate && candidate.url, "grid");
        if (!grid) continue;
        return {
            urls: [...new Set(candidates.filter(c => c && !(Number(c.width) > 0 && Number(c.height) > 0 && Number(c.height) <= Number(c.width)))
                .map(c => trustedSteamGridDbUrl(c.url, "grid")).filter(Boolean))].slice(0, 50),
            url: grid,
            preview: trustedSteamGridDbUrl(candidate && candidate.thumb, "thumb") || grid,
        };
    }
    return null;
}

function steamGridDbArtwork(fetchImpl, game, env, orientation) {
    return orientation === "portrait"
        ? steamGridDbGrid(fetchImpl, game, env)
        : steamGridDbHero(fetchImpl, game, env);
}

async function steamGridDbTitleLogo(fetchImpl, game, env) {
    if (!game) return "";
    const url = new URL("https://www.steamgriddb.com/api/v2/logos/game/"
        + encodeURIComponent(game.id));
    url.searchParams.set("mimes", "image/png,image/webp");
    url.searchParams.set("types", "static");
    url.searchParams.set("nsfw", "false");
    url.searchParams.set("humor", "false");
    url.searchParams.set("epilepsy", "false");
    let body;
    try {
        body = await fetchJson(fetchImpl, url, steamGridDbRequest(env), "steamgriddb");
    } catch (error) {
        return "";
    }
    const languageRank = candidate => candidate && candidate.language === "en" ? 0
        : !candidate || !candidate.language || candidate.language === "00" ? 1 : 2;
    const styleRank = candidate => candidate && candidate.style === "official" ? 0
        : candidate && candidate.style === "custom" ? 1
            : candidate && candidate.style === "white" ? 2 : 3;
    const candidates = Array.isArray(body && body.data) ? body.data.slice() : [];
    candidates.sort((a, b) => languageRank(a) - languageRank(b)
        || styleRank(a) - styleRank(b)
        || (Number(b && b.score) || 0) - (Number(a && a.score) || 0)
        || (Number(b && b.upvotes) || 0) - (Number(a && a.upvotes) || 0)
        || (Number(b && b.width) || 0) * (Number(b && b.height) || 0)
            - (Number(a && a.width) || 0) * (Number(a && a.height) || 0)
        || (Number(a && a.id) || 0) - (Number(b && b.id) || 0));
    for (const candidate of candidates) {
        const logo = trustedSteamGridDbUrl(candidate && candidate.url, "logo");
        if (logo) return logo;
    }
    return "";
}

async function steamGridDbBaseGameArtwork(fetchImpl, query, exactGame, env, orientation) {
    const baseTitle = baseGameTitle(query);
    if (!baseTitle) return null;
    const baseMatch = await searchSteamGridDb(fetchImpl, baseTitle, env);
    if (!baseMatch.game || Number(baseMatch.game.id) === Number(exactGame && exactGame.id)) {
        return null;
    }
    return steamGridDbArtwork(fetchImpl, baseMatch.game, env, orientation);
}

async function tvdbIdForTmdbSeries(fetchImpl, seriesId, env) {
    const url = new URL("https://api.themoviedb.org/3/tv/"
        + encodeURIComponent(seriesId) + "/external_ids");
    const body = await fetchJson(fetchImpl, url, tmdbRequest(url, env), "tmdb");
    const id = Number(body && body.tvdb_id);
    return Number.isSafeInteger(id) && id > 0 ? String(id) : "";
}

function trustedFanartUrl(raw) {
    try {
        const url = new URL(String(raw || ""));
        const host = url.hostname.toLowerCase();
        if (url.protocol !== "https:" || url.username || url.password
                || (host !== "fanart.tv" && !host.endsWith(".fanart.tv"))) return "";
        return url.href;
    } catch (error) {
        return "";
    }
}

async function fanartArtwork(fetchImpl, media, clientKey, env, knownTvdbId, prefer4k = false) {
    if (!env.FANART_API_KEY) return null;
    const type = mediaType(media);
    let fanartId = String(media && media.id || "");
    if (type === "tv") {
        if (knownTvdbId === undefined) {
            try {
                fanartId = await tvdbIdForTmdbSeries(fetchImpl, media.id, env);
            } catch (error) {
                return null;
            }
        } else {
            fanartId = knownTvdbId;
        }
    }
    if (!fanartId) return null;
    const url = new URL("https://webservice.fanart.tv/v3/"
        + (type === "tv" ? "tv/" : "movies/") + encodeURIComponent(fanartId));
    url.searchParams.set("api_key", env.FANART_API_KEY);
    if (clientKey) url.searchParams.set("client_key", clientKey);
    let body;
    try {
        body = await fetchJson(fetchImpl, url, { headers: { "Accept": "application/json" } }, "fanart");
    } catch (error) {
        // A rejected optional personal key must not disable the server's fanart
        // access or change artwork provider priority between otherwise equal clients.
        if (!clientKey || error.code !== "fanart_authentication") return null;
        url.searchParams.delete("client_key");
        try {
            body = await fetchJson(fetchImpl, url, { headers: { "Accept": "application/json" } }, "fanart");
        } catch (_) {
            // Provider failure must still degrade to the next enabled provider.
            return null;
        }
    }
    // Only the explicit API value guarantees a textless label. Missing/empty
    // language is unknown, not evidence that the pixels contain no title.
    const isTextless = (candidate) => candidate && candidate.lang === "00";
    const languageRank = candidate => isTextless(candidate) ? 0 : candidate && !candidate.lang ? 1 : 2;
    const selectedInfo = new Map();
    const alternatives = new Map();
    const best = (key) => {
        const candidates = Array.isArray(body && body[key]) ? body[key].slice() : [];
        candidates.sort((a, b) => languageRank(a) - languageRank(b)
            || (parseInt(b.likes, 10) || 0) - (parseInt(a.likes, 10) || 0));
        const urls = [...new Set(candidates.map(candidate => trustedFanartUrl(candidate && candidate.url)).filter(Boolean))].slice(0, 50);
        if (urls.length) alternatives.set(urls[0], urls);
        for (const candidate of candidates) {
            const trusted = trustedFanartUrl(candidate && candidate.url);
            if (trusted) {
                const language = isTextless(candidate) ? "00"
                    : /^[a-z]{2}$/.test(candidate.lang || "") ? candidate.lang : null;
                selectedInfo.set(trusted, {
                    kind: key === "tvposter" || key === "movieposter" ? "poster" : "background",
                    language,
                    containsText: language === null ? null : language !== "00",
                });
                diagnostics.selection({ scope: "provider-candidate", provider: "fanart", kind: key, policy: "prefer-textless",
                    candidates: candidates.length,
                    textlessCandidates: candidates.filter(item => isTextless(item) && trustedFanartUrl(item.url)).length,
                    reason: isTextless(candidate) ? "textless-candidate" : "no-textless-candidate",
                    selected: { id: String(candidate.id || ""), url: trusted,
                        language: typeof candidate.lang === "string" ? candidate.lang : null,
                        containsText: language === null ? null : language !== "00",
                        likes: parseInt(candidate.likes, 10) || 0 } });
                return trusted;
            }
        }
        return "";
    };
    const landscape = (prefer4k ? best(type === "tv" ? "show4kbackground" : "movie4kbackground") : "")
        || best(type === "tv" ? "showbackground" : "moviebackground");
    const portrait = best(type === "tv" ? "tvposter" : "movieposter");
    return {
        landscape, portrait,
        landscapeUrls: alternatives.get(landscape), portraitUrls: alternatives.get(portrait),
        landscapeInfo: selectedInfo.get(landscape),
        portraitInfo: selectedInfo.get(portrait),
        logo: (() => {
            const keys = type === "tv" ? ["hdtvlogo", "clearlogo"] : ["hdmovielogo", "movielogo"];
            for (const key of keys) {
                const candidates = Array.isArray(body && body[key])
                    ? body[key].filter((item) => item && typeof item === "object") : [];
                const rank = (item) => item.lang === "en" ? 0 : !item.lang || item.lang === "00" ? 1 : 2;
                candidates.sort((a, b) => rank(a) - rank(b)
                    || (parseInt(b.likes, 10) || 0) - (parseInt(a.likes, 10) || 0));
                for (const candidate of candidates) {
                    const url = trustedFanartUrl(candidate && candidate.url);
                    if (url) return url;
                }
            }
            return "";
        })(),
    };
}

function trustedTvmazeUrl(raw) {
    try {
        const url = new URL(String(raw || ""));
        if (url.protocol !== "https:" || url.username || url.password
                || url.hostname.toLowerCase() !== "static.tvmaze.com") return "";
        return url.href;
    } catch (error) {
        return "";
    }
}

async function tvmazeArtwork(fetchImpl, media, tvdbId) {
    if (mediaType(media) !== "tv" || !tvdbId) return null;
    const lookupUrl = new URL("https://api.tvmaze.com/lookup/shows");
    lookupUrl.searchParams.set("thetvdb", tvdbId);
    let show;
    try {
        show = await fetchJson(fetchImpl, lookupUrl, {
            headers: { "Accept": "application/json" },
        }, "tvmaze");
    } catch (error) {
        // TVmaze is an optional art source. A miss or outage must not block later providers.
        return null;
    }
    const showId = Number(show && show.id);
    if (!Number.isSafeInteger(showId) || showId <= 0) return null;
    let images;
    try {
        images = await fetchJson(fetchImpl,
            new URL("https://api.tvmaze.com/shows/" + encodeURIComponent(showId) + "/images"), {
                headers: { "Accept": "application/json" },
            }, "tvmaze");
    } catch (error) {
        return null;
    }
    const area = (candidate) => {
        const original = candidate && candidate.resolutions && candidate.resolutions.original;
        return Math.max(0, Number(original && original.width) || 0)
            * Math.max(0, Number(original && original.height) || 0);
    };
    const alternatives = {};
    const best = (type) => {
        const candidates = Array.isArray(images) ? images.filter((candidate) =>
            candidate && candidate.type === type).slice() : [];
        candidates.sort((a, b) => Number(!!b.main) - Number(!!a.main) || area(b) - area(a));
        alternatives[type] = [...new Set(candidates.map(candidate => trustedTvmazeUrl(candidate.resolutions && candidate.resolutions.original && candidate.resolutions.original.url)).filter(Boolean))].slice(0, 50);
        for (const candidate of candidates) {
            const original = candidate.resolutions && candidate.resolutions.original;
            const trusted = trustedTvmazeUrl(original && original.url);
            if (trusted) return trusted;
        }
        return "";
    };
    return { landscape: best("background"), portrait: best("poster"), logo: best("typography"),
        landscapeUrls: alternatives.background, portraitUrls: alternatives.poster };
}

function tmdbImageUrl(path, size) {
    if (typeof path !== "string" || !/^\/[A-Za-z0-9._~!$&'()*+,;=:@%/-]+$/.test(path)) return "";
    return "https://image.tmdb.org/t/p/" + size + path;
}

async function tmdbTitleLogo(fetchImpl, media, env) {
    const type = mediaType(media);
    const id = Number(media && media.id);
    if (!Number.isSafeInteger(id) || id <= 0) return "";
    const url = new URL("https://api.themoviedb.org/3/" + type + "/"
        + encodeURIComponent(id) + "/images");
    // Keep the existing English/textless title-logo policy. Other localized
    // languages remain a future client-locale extension rather than a guess here.
    url.searchParams.set("include_image_language", "en,null");
    let body;
    try {
        body = await fetchJson(fetchImpl, url, tmdbRequest(url, env), "tmdb");
    } catch (error) {
        return "";
    }
    const languageRank = candidate => candidate && candidate.iso_639_1 === "en" ? 0
        : !candidate || !candidate.iso_639_1 ? 1 : 2;
    const candidates = Array.isArray(body && body.logos) ? body.logos.slice() : [];
    candidates.sort((a, b) => languageRank(a) - languageRank(b)
        || (Number(b && b.vote_average) || 0) - (Number(a && a.vote_average) || 0)
        || (Number(b && b.vote_count) || 0) - (Number(a && a.vote_count) || 0)
        || (Number(b && b.width) || 0) * (Number(b && b.height) || 0)
            - (Number(a && a.width) || 0) * (Number(a && a.height) || 0));
    for (const candidate of candidates) {
        const logo = tmdbImageUrl(candidate && candidate.file_path, "original");
        if (logo && /\.(?:png|webp)$/i.test(new URL(logo).pathname)) return logo;
    }
    return "";
}

function tintPreviewUrl(source, backdrop, tmdbPath) {
    if (source === "tmdb") return tmdbImageUrl(tmdbPath, "w92");
    if (source === "tvmaze") return trustedTvmazeUrl(backdrop);
    if (source !== "fanart") return "";
    try {
        const url = new URL(backdrop);
        url.pathname = url.pathname.replace("/fanart/", "/preview/");
        return url.href;
    } catch (error) {
        return "";
    }
}

async function defaultTintForImage(fetchImpl, url) {
    if (!url) return [...WHITE_TINT];
    const timing = diagnostics.image(url);
    const startedAt = Date.now();
    const loggedUrl = safeDebugUrl(url);
    debugLog("info", "tint.request", { url: loggedUrl });
    try {
        const response = await fetchImpl(url, {
            headers: { "Accept": "image/*", "User-Agent": "24sevenfm-covers-backdrop-resolver/1.0" },
            signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
        });
        timing.headers(response.status);
        debugLog("info", "tint.response", {
            url: loggedUrl,
            status: response.status,
            duration_ms: Date.now() - startedAt,
        });
        if (!response.ok) {
            timing.finish("fallback", "image_http_" + response.status);
            return [...WHITE_TINT];
        }
        // Enforce the limit while streaming, even without a trustworthy length.
        // An aborted/partial image must never reach the decoder.
        const bytes = await limitedImageBytes(response);
        timing.downloaded(bytes.length);
        // Load sharp lazily: unit tests inject the tint reader, while Vercel bundles
        // the native dependency only for the production function that needs it.
        const sharp = require("sharp");
        const analysisStarted = performance.now();
        const input = sharp(bytes, { limitInputPixels: MAX_TINT_IMAGE_PIXELS });
        const metadata = await input.metadata();
        Object.assign(timing.result, { width: metadata.width, height: metadata.height, format: metadata.format });
        const stats = await input.toColourspace("srgb").stats();
        timing.result.analysisMs = diagnostics.milliseconds(analysisStarted);
        timing.finish("ok");
        debugLog("info", "tint.decoded", {
            url: loggedUrl,
            bytes: bytes.length,
            duration_ms: Date.now() - startedAt,
        });
        return tintFromMeans(stats.channels.slice(0, 3).map((channel) => channel.mean));
    } catch (error) {
        timing.finish("fallback", error.code || "image_decode_failed");
        debugLog("warn", "tint.failure", {
            url: loggedUrl,
            duration_ms: Date.now() - startedAt,
            error_name: error && error.name || "Error",
            error_message: error && error.message || "request failed",
        });
        // Artwork is still useful when tint decoding fails; white is the safe UI fallback.
        return [...WHITE_TINT];
    }
}

function responseHeader(response, name) {
    return response && response.headers && typeof response.headers.get === "function"
        ? response.headers.get(name) : null;
}

async function limitedImageBytes(response) {
    const declaredSize = Number(responseHeader(response, "content-length") || 0);
    if (declaredSize > MAX_TINT_IMAGE_BYTES) {
        if (response.body && typeof response.body.cancel === "function")
            await response.body.cancel().catch(() => {});
        throw new ResolverError("image_too_large", 413, "image exceeds the byte limit");
    }
    if (!response.body || typeof response.body.getReader !== "function") {
        const bytes = Buffer.from(await response.arrayBuffer());
        if (!bytes.length || bytes.length > MAX_TINT_IMAGE_BYTES) {
            throw new ResolverError(bytes.length ? "image_too_large" : "invalid_image", bytes.length ? 413 : 422);
        }
        return bytes;
    }

    const chunks = [];
    const reader = response.body.getReader();
    let total = 0;
    while (true) {
        const part = await reader.read();
        if (part.done) break;
        total += part.value.byteLength;
        if (total > MAX_TINT_IMAGE_BYTES) {
            await reader.cancel();
            throw new ResolverError("image_too_large", 413, "image exceeds the byte limit");
        }
        chunks.push(Buffer.from(part.value));
    }
    if (!total) throw new ResolverError("invalid_image", 422, "image is empty");
    return Buffer.concat(chunks, total);
}

async function defaultTintFromBytes(bytes, timing) {
    try {
        const sharp = require("sharp");
        const input = sharp(bytes, { limitInputPixels: MAX_TINT_IMAGE_PIXELS });
        const metadata = await input.metadata();
        if (timing) Object.assign(timing.result,
            { width: metadata.width, height: metadata.height, format: metadata.format });
        const stats = await input.toColourspace("srgb").stats();
        return tintFromMeans(stats.channels.slice(0, 3).map((channel) => channel.mean));
    } catch (error) {
        throw new ResolverError("invalid_image", 422, "image cannot be decoded safely");
    }
}

async function coverTintForUrl(rawUrl, dependencies) {
    let currentUrl = trustedCoverTintUrl(rawUrl, dependencies.env);
    if (!currentUrl) throw new ResolverError("invalid_image_url", 400, "image URL is not allowed");
    const timing = diagnostics.image(currentUrl);
    const signal = AbortSignal.timeout(PROVIDER_TIMEOUT_MS);
    try {
        for (let redirects = 0; redirects <= MAX_TINT_REDIRECTS; redirects++) {
            let response;
            try {
                response = await dependencies.fetchImpl(currentUrl, {
                    headers: {
                        "Accept": "image/jpeg, image/png, image/webp",
                        "User-Agent": "24sevenfm-covers-tint-resolver/1.0",
                    },
                    redirect: "manual",
                    signal,
                });
                timing.result.url = diagnostics.safeUrl(currentUrl);
                timing.headers(response.status);
            } catch (error) {
                throw new ResolverError("image_unavailable", 502, "image request failed");
            }

            if ([301, 302, 303, 307, 308].includes(response.status)) {
                if (redirects === MAX_TINT_REDIRECTS) {
                    throw new ResolverError("image_unavailable", 502, "too many image redirects");
                }
                let redirected;
                try {
                    redirected = new URL(responseHeader(response, "location") || "", currentUrl).href;
                } catch (error) {
                    redirected = "";
                }
                currentUrl = trustedCoverTintUrl(redirected, dependencies.env);
                if (!currentUrl) {
                    throw new ResolverError("image_redirect_not_allowed", 502, "image redirect is not allowed");
                }
                continue;
            }
            if (response.status === 429 || response.status >= 500) {
                throw new ResolverError("image_unavailable", 502, "image host is temporarily unavailable");
            }
            if (!response.ok) throw new ResolverError("image_response", 502, "image host rejected the request");

            const contentType = String(responseHeader(response, "content-type") || "")
                .split(";", 1)[0].trim().toLowerCase();
            if (!new Set(["image/jpeg", "image/png", "image/webp"]).has(contentType)) {
                throw new ResolverError("invalid_image_type", 415, "response is not a supported image");
            }
            let bytes;
            try {
                bytes = await limitedImageBytes(response);
                timing.downloaded(bytes.length);
            } catch (error) {
                if (error instanceof ResolverError) throw error;
                throw new ResolverError("image_unavailable", 502, "image body could not be read");
            }
            const started = performance.now();
            const tint = await dependencies.tintFromBytes(bytes, timing);
            timing.result.analysisMs = diagnostics.milliseconds(started);
            timing.finish("ok");
            return tint;
        }
        throw new ResolverError("image_unavailable", 502, "image could not be resolved");
    } catch (error) {
        timing.finish("error", error.code || "image_unavailable");
        throw error;
    }
}

function hasTmdbCredential(env) {
    return !!String(env.TMDB_READ_TOKEN || env.TMDB_API_TOKEN || env.TMDB_API_KEY || "").trim();
}

function hasSteamGridDbCredential(env) {
    return !!String(env.STEAMGRIDDB_API_KEY || "").trim();
}

async function screenArt(fetchImpl, media, providers, clientKey, env,
    orientation = "landscape", prefer4k = false, includeAlternatives = false) {
    let tvdbIdPromise = null;
    let landscapeFallback = null;
    let logo = null;
    const tvdbId = () => {
        if (!tvdbIdPromise) {
            tvdbIdPromise = tvdbIdForTmdbSeries(fetchImpl, media.id, env)
                .catch(() => "");
        }
        return tvdbIdPromise;
    };
    for (const provider of providers) {
        let artwork = null;
        if (provider === "fanart") {
            artwork = await fanartArtwork(fetchImpl, media, clientKey, env,
                mediaType(media) === "tv" && env.FANART_API_KEY ? await tvdbId() : undefined, prefer4k);
        } else if (provider === "tmdb") {
            // TMDB's largest resized variants are w1280 (backdrop) and w780
            // (poster). Above the shared HD threshold, use the uploaded original.
            // Keep this tied to prefer4k: clients and the metadata cache bucket
            // artwork by that same resolution class, not every viewport size.
            artwork = {
                landscape: tmdbImageUrl(media.backdrop_path, prefer4k ? "original" : "w1280"),
                portrait: tmdbImageUrl(media.poster_path, prefer4k ? "original" : "w780"),
            };
            // Keep the selected default stable, with the provider's other images
            // available for manual cycling. An optional catalog failure must not
            // discard the default artwork supplied by the search result.
            if (includeAlternatives) try {
                const imagesUrl = new URL("https://api.themoviedb.org/3/" + mediaType(media)
                    + "/" + encodeURIComponent(media.id) + "/images");
                const images = await fetchJson(fetchImpl, imagesUrl, tmdbRequest(imagesUrl, env), "tmdb");
                const urls = (key, first, size) => [...new Set([first,
                    ...(Array.isArray(images && images[key]) ? images[key] : [])
                        .map(item => tmdbImageUrl(item && item.file_path, size)),
                ].filter(Boolean))].slice(0, 50);
                artwork.landscapeUrls = urls("backdrops", artwork.landscape, prefer4k ? "original" : "w1280");
                artwork.portraitUrls = urls("posters", artwork.portrait, prefer4k ? "original" : "w780");
                artwork.landscape = artwork.landscape || artwork.landscapeUrls[0];
                artwork.portrait = artwork.portrait || artwork.portraitUrls[0];
            } catch (_) { /* retain the search result's default */ }
            diagnostics.selection({ scope: "provider-candidate", provider: "tmdb", kind: orientation === "portrait" ? "poster" : "background",
                policy: "default-path", reason: orientation === "portrait" ? "media-poster-path" : "media-backdrop-path",
                selected: { url: orientation === "portrait" ? artwork.portrait : artwork.landscape,
                    language: null, containsText: null } });
        } else if (provider === "tvmaze" && mediaType(media) === "tv") {
            artwork = await tvmazeArtwork(fetchImpl, media, await tvdbId());
        }
        if (!artwork) continue;
        if (!logo && artwork.logo) logo = { url: artwork.logo, source: provider };
        const tmdbPath = orientation === "portrait" ? media.poster_path : media.backdrop_path;
        const url = orientation === "portrait" ? artwork.portrait : artwork.landscape;
        if (url) {
            return {
                url,
                source: provider,
                urls: orientation === "portrait" ? artwork.portraitUrls : artwork.landscapeUrls,
                preview: tintPreviewUrl(provider, url, tmdbPath),
                logo,
                artwork: orientation === "portrait" ? artwork.portraitInfo : artwork.landscapeInfo,
            };
        }
        // Portrait assets are less complete than landscape catalogs. Preserve the
        // existing backdrop as a last resort, but only after every enabled provider
        // has had a chance to return a real poster in the configured order.
        if (orientation === "portrait" && !landscapeFallback && artwork.landscape) {
            landscapeFallback = {
                url: artwork.landscape,
                urls: artwork.landscapeUrls,
                source: provider,
                preview: tintPreviewUrl(provider, artwork.landscape, media.backdrop_path),
                logo,
                artwork: artwork.landscapeInfo,
            };
        }
    }
    return landscapeFallback;
}

async function titleLogoForResolvedMedia(fetchImpl, resolved, providers, clientKey, env) {
    const media = resolved && resolved.media;
    if (!media) return null;
    if (media.type === "game") {
        if (!providers.includes("steamgriddb")) return null;
        const url = await steamGridDbTitleLogo(fetchImpl, {
            id: media.id,
            name: media.title,
        }, env);
        return url ? { url, source: "steamgriddb" } : null;
    }
    if (media.type !== "movie" && media.type !== "tv") return null;

    const providerMedia = media.type === "tv"
        ? { id: media.id, name: media.title, media_type: "tv" }
        : { id: media.id, title: media.title, media_type: "movie" };
    const selectedIndex = providers.indexOf(resolved.source);
    const logoProviders = selectedIndex >= 0 ? providers.slice(selectedIndex) : providers;
    let tvdbIdPromise = null;
    const tvdbId = () => {
        if (!tvdbIdPromise) {
            tvdbIdPromise = tvdbIdForTmdbSeries(fetchImpl, media.id, env).catch(() => "");
        }
        return tvdbIdPromise;
    };
    for (const provider of logoProviders) {
        let url = "";
        if (provider === "tmdb") {
            url = await tmdbTitleLogo(fetchImpl, providerMedia, env);
        } else if (provider === "fanart" && provider !== resolved.source) {
            const artwork = await fanartArtwork(fetchImpl, providerMedia, clientKey, env,
                media.type === "tv" ? await tvdbId() : undefined);
            url = artwork && artwork.logo || "";
        } else if (provider === "tvmaze" && media.type === "tv"
                && provider !== resolved.source) {
            const artwork = await tvmazeArtwork(fetchImpl, providerMedia, await tvdbId());
            url = artwork && artwork.logo || "";
        }
        if (url) return { url, source: provider };
    }
    return null;
}

function cleanCertification(raw, country) {
    const value = String(raw || "").trim();
    if (!value || value.length > 32 || /[\u0000-\u001F\u007F]/.test(value)) return "";
    if (country !== "DE") return value;
    const match = value.match(/(?:^|\D)(0|6|12|16|18)(?:\D|$)/);
    return match ? match[1] : "";
}

function movieCertification(countryResult, country) {
    const rank = new Map([[3, 0], [2, 1], [1, 2], [4, 3], [5, 4], [6, 5]]);
    return (Array.isArray(countryResult && countryResult.release_dates)
        ? countryResult.release_dates : [])
        .map((release, index) => ({
            rating: cleanCertification(release && release.certification, country),
            rank: rank.has(Number(release && release.type))
                ? rank.get(Number(release.type)) : 99,
            index,
        }))
        .filter((release) => release.rating)
        .sort((a, b) => a.rank - b.rank || a.index - b.index)[0]?.rating || "";
}

function cleanTvContentDescriptors(raw, rating) {
    const allowed = TV_CONTENT_DESCRIPTORS[rating] || [];
    if (!allowed.length) return [];
    const supplied = new Set((Array.isArray(raw) ? raw : [])
        .filter((value) => typeof value === "string")
        .map((value) => value.trim().toUpperCase()));
    // TV-Y7-FV carries FV in the rating itself, even when TMDB's optional
    // descriptors array is empty.
    if (rating === "TV-Y7-FV") supplied.add("FV");
    return allowed.filter((descriptor) => supplied.has(descriptor));
}

function certificationResponse(country, rating, type, descriptors) {
    if (!rating) return null;
    if (country === "US" && /^(?:TV-)?NR$/i.test(rating)) return null;
    if (country === "DE") {
        return {
            country,
            system: "FSK",
            rating,
            label: "FSK " + rating,
            logo: FSK_LOGOS[rating] || null,
        };
    }
    const response = {
        country,
        system: type === "tv" ? "TV Parental Guidelines" : "MPA",
        rating,
        label: rating,
    };
    response.logo = type === "tv"
        ? TV_PARENTAL_GUIDELINES_LOGOS[rating] || null
        : MPA_LOGOS[rating] || null;
    if (type === "tv") response.descriptors = cleanTvContentDescriptors(descriptors, rating);
    return response;
}

async function screenCertifications(fetchImpl, media, countries, env) {
    if (!countries.length) return [];
    const type = mediaType(media);
    const url = new URL("https://api.themoviedb.org/3/" + type + "/"
        + encodeURIComponent(media.id) + (type === "tv" ? "/content_ratings" : "/release_dates"));
    const body = await fetchJson(fetchImpl, url, tmdbRequest(url, env), "tmdb");
    const results = Array.isArray(body && body.results) ? body.results : [];
    return countries.map((country) => {
        const countryResult = results.find((entry) => entry && entry.iso_3166_1 === country);
        const raw = type === "tv" ? countryResult && countryResult.rating
            : movieCertification(countryResult, country);
        return certificationResponse(country, cleanCertification(raw, country), type,
            type === "tv" && countryResult && countryResult.descriptors);
    }).filter(Boolean);
}

function screenMediaResponse(media, query) {
    return media ? { id: media.id, title: mediaTitle(media) || query, type: mediaType(media) } : null;
}

function gameMediaResponse(game, query) {
    return game ? { id: Number(game.id), title: game.name || query, type: "game" } : null;
}

function withCertifications(response, certifications, ratingCountries) {
    if (ratingCountries.length) response.certifications = certifications;
    return response;
}

async function resolvedArtResponse(media, art, dependencies,
    certificationsPromise = Promise.resolve([]), ratingCountries = []) {
    diagnostics.selection({ scope: "display-artwork", provider: art.source,
        url: art.url, previewUrl: art.preview || null, artwork: art.artwork || null });
    const [tint, certifications] = await Promise.all([
        dependencies.tintForImage(art.preview, dependencies.fetchImpl),
        certificationsPromise,
    ]);
    return withCertifications({ media, backdrop: art.url, source: art.source, tint,
        ...(art.urls && art.urls.length > 1 ? { backdrops: art.urls.map(url => ({ url, source: art.source })) } : {}),
        ...(art.artwork ? { artwork: art.artwork } : {}),
        ...(art.logo ? { logo: art.logo } : {}) },
        certifications, ratingCountries);
}

async function resolveBackdrop(query, providers, clientKey, dependencies, requestHint = "auto",
    artist = "", options = {}) {
    const ratingCountries = Array.isArray(options.ratingCountries) ? options.ratingCountries : [];
    const includeArt = options.includeArt !== false;
    const viewport = options.viewport;
    // Format and quality both derive from the same physical render dimensions.
    // No client-supplied poster/orientation flag can override the aspect ratio.
    const artOrientation = viewport && viewport.height > viewport.width ? "portrait" : "landscape";
    const prefer4k = !!(viewport && (viewport.width > 1920 || viewport.height > 1080));
    const screenQueries = Array.isArray(options.screenQueries) && options.screenQueries.length
        ? options.screenQueries : [query];
    const requireExactScreenMatch = options.requireExactScreenMatch === true;
    if (options.suppress === true) {
        return withCertifications(
            { media: null, backdrop: null, source: null, tint: [...WHITE_TINT] },
            [], ratingCountries);
    }
    const hint = configuredMediaHint(query, requestHint, dependencies.env);
    const wantsScreen = ratingCountries.length > 0 || (includeArt
        && providers.some((provider) =>
            provider === "fanart" || provider === "tmdb" || provider === "tvmaze"));
    const wantsGame = includeArt && providers.includes("steamgriddb");
    const screenAvailable = wantsScreen && hasTmdbCredential(dependencies.env);
    const gameAvailable = wantsGame && hasSteamGridDbCredential(dependencies.env);
    if (!screenAvailable && !gameAvailable) {
        throw new ResolverError("resolver_not_configured", 503,
            "no requested backdrop provider is configured");
    }

    let categories;
    if (hint === "game") {
        categories = gameAvailable ? ["game"] : [];
    } else if (hint === "screen" || hint === "movie" || hint === "tv") {
        categories = screenAvailable ? ["screen"] : [];
    } else {
        categories = [];
        if (screenAvailable) categories.push("screen");
        if (gameAvailable) categories.push("game");
        categories.sort((a, b) => {
            const rank = (category) => category === "game"
                ? providers.indexOf("steamgriddb")
                : Math.min(...providers.map((provider, index) =>
                    provider === "fanart" || provider === "tmdb" || provider === "tvmaze"
                        ? index : Infinity));
            return rank(a) - rank(b);
        });
    }
    if (!categories.length) {
        return withCertifications(
            { media: null, backdrop: null, source: null, tint: [...WHITE_TINT] },
            [], ratingCountries);
    }

    const errors = [];
    let matchedWithoutArt = null;
    let matchedCertifications = [];
    for (const category of categories) {
        if (category === "screen") {
            // Start the exact composer lookup beside the title lookup. A uniquely
            // identified Sound person validates every exact screen-title match before
            // it is accepted and can also select the right work among same-title
            // releases. A non-exact credit fallback remains disabled for compilation
            // prefixes that explicitly require an exact provider title.
            const personLookup = artist
                ? searchTmdbPerson(dependencies.fetchImpl, artist, query,
                dependencies.env).then((result) => result, (error) => ({ error })) : null;
            let match = null;
            let fallbackMatch = null;
            let matchedQuery = query;
            let successfulTitleLookup = false;
            let rejectedComposerMismatch = false;
            let composerValidatedMatch = false;
            const titleErrors = [];
            const titleLookups = await Promise.all(screenQueries.map(async (candidate) => {
                try {
                    return { candidate, match: await searchTmdb(dependencies.fetchImpl, candidate,
                        dependencies.env, hint === "movie" || hint === "tv" ? hint : undefined,
                        hint === "auto") };
                } catch (error) {
                    return { candidate, error };
                }
            }));
            for (const lookup of titleLookups) {
                if (lookup.error) {
                    titleErrors.push(lookup.error);
                    continue;
                }
                successfulTitleLookup = true;
                if (lookup.match && lookup.match.exact) {
                    match = lookup.match;
                    matchedQuery = lookup.candidate;
                    break;
                }
                if (!fallbackMatch && lookup.match && lookup.match.media) {
                    fallbackMatch = lookup.match;
                    matchedQuery = lookup.candidate;
                }
            }
            if (!match && !requireExactScreenMatch) match = fallbackMatch;
            if (match && match.exact && personLookup && match.exactMatches.length > 1) {
                const personResult = await personLookup;
                if (personResult.error) {
                    errors.push(personResult.error);
                } else if (personResult.person) {
                    try {
                        const credit = personResult.credit || await composerCreditForAlbum(
                            dependencies.fetchImpl, personResult.person, query, dependencies.env);
                        const creditedMatch = credit && match.exactMatches.find((candidate) =>
                            Number(candidate.id) === Number(credit.id)
                            && mediaType(candidate) === mediaType(credit));
                        if (creditedMatch) {
                            match = { ...match, media: creditedMatch };
                            composerValidatedMatch = true;
                        }
                    } catch (error) {
                        errors.push(error);
                    }
                }
            }
            if (match && match.exact && personLookup && !composerValidatedMatch) {
                const personResult = await personLookup;
                if (personResult.error) {
                    errors.push(personResult.error);
                } else if (personResult.person
                        && personResult.person.known_for_department === "Sound") {
                    try {
                        const creditedMedia = personResult.credit;
                        const creditedMatch = creditedMedia
                            && Number(creditedMedia.id) === Number(match.media.id)
                            && mediaType(creditedMedia) === mediaType(match.media);
                        const composerIds = creditedMedia ? null : await screenComposerIds(
                            dependencies.fetchImpl, match.media, dependencies.env);
                        if (!options.allowSourceMusicArtistMismatch
                                && ((creditedMedia && !creditedMatch)
                                || (composerIds && composerIds.size
                                    && !composerIds.has(Number(personResult.person.id))))) {
                            match = null;
                            rejectedComposerMismatch = true;
                        } else if (creditedMatch) {
                            composerValidatedMatch = true;
                        }
                    } catch (error) {
                        // Missing credits are not negative evidence. Keep the exact
                        // title match when TMDB cannot complete this refinement.
                        errors.push(error);
                    }
                }
            }
            // A rejected exact title is precisely where the artist's unique composer
            // credit can recover another release with the same title. This is still
            // an exact lookup: the credit matcher requires one exact Sound person,
            // one whole title sequence, and an explicit soundtrack writing job.
            if ((!match || !match.exact) && personLookup
                    && (!requireExactScreenMatch || rejectedComposerMismatch)) {
                const personResult = await personLookup;
                if (personResult.error) {
                    errors.push(personResult.error);
                } else if (personResult.person) {
                    try {
                        const credit = personResult.credit || await composerCreditForAlbum(
                            dependencies.fetchImpl, personResult.person, query, dependencies.env);
                        if (credit) match = { media: credit, exact: true };
                    } catch (error) {
                        errors.push(error);
                    }
                }
            }
            if (!match || !match.media) {
                if (!successfulTitleLookup) errors.push(...titleErrors);
                continue;
            }
            if (!match.exact) continue;
            const media = screenMediaResponse(match.media, matchedQuery);
            const certifications = ratingCountries.length
                ? screenCertifications(dependencies.fetchImpl, match.media, ratingCountries,
                    dependencies.env).catch(() => [])
                : Promise.resolve([]);
            const art = includeArt ? await screenArt(dependencies.fetchImpl, match.media, providers,
                clientKey, dependencies.env, artOrientation, prefer4k, options.includeAlternatives) : null;
            if (art) return resolvedArtResponse(media, art, dependencies,
                certifications, ratingCountries);
            if (!matchedWithoutArt) {
                matchedWithoutArt = media;
                matchedCertifications = await certifications;
            }
            continue;
        } else {
            let match;
            try {
                match = await searchSteamGridDb(dependencies.fetchImpl, query, dependencies.env, {
                    allowPrefix: options.allowGameTitleExtension === true,
                });
            } catch (error) {
                errors.push(error);
                continue;
            }
            if (!match.game) continue;
            const media = gameMediaResponse(match.game, query);
            let gameArt = await steamGridDbArtwork(dependencies.fetchImpl, match.game,
                dependencies.env, artOrientation);
            if (!gameArt) {
                try {
                    // SteamGridDB sometimes has a verified expansion entry but stores
                    // its artwork only on the exact base-game entry. Restrict this
                    // fallback to explicit "Base game: Subtitle" titles and require
                    // another exact provider match before borrowing that artwork.
                    gameArt = await steamGridDbBaseGameArtwork(dependencies.fetchImpl,
                        query, match.game, dependencies.env, artOrientation);
                } catch (error) {
                    errors.push(error);
                }
            }
            // A game may have heroes but no vertical grid. Retain the old landscape
            // result as a portrait-mode fallback only after the grid lookup misses.
            if (!gameArt && artOrientation === "portrait") {
                try {
                    gameArt = await steamGridDbBaseGameArtwork(dependencies.fetchImpl,
                        query, match.game, dependencies.env, "landscape")
                        || await steamGridDbHero(dependencies.fetchImpl, match.game,
                            dependencies.env);
                } catch (error) {
                    errors.push(error);
                }
            }
            if (gameArt) {
                return resolvedArtResponse(media, {
                    url: gameArt.url, urls: gameArt.urls, preview: gameArt.preview, source: "steamgriddb",
                }, dependencies, Promise.resolve([]), ratingCountries);
            }
            if (!matchedWithoutArt) {
                matchedWithoutArt = media;
                matchedCertifications = [];
            }
            continue;
        }
    }

    if (!matchedWithoutArt && errors.length) throw errors[0];
    return withCertifications({
        media: matchedWithoutArt,
        backdrop: null,
        source: null,
        tint: [...WHITE_TINT],
    }, matchedCertifications, ratingCountries);
}

function sendJson(res, status, body) {
    debugLog("info", "response.body", { status, body });
    res.statusCode = status;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(JSON.stringify(diagnostics.response(body)));
}

function createHandler(options = {}) {
    const env = options.env || process.env;
    const fetchImpl = options.fetchImpl || globalThis.fetch;
    const tintForImage = options.tintForImage
        || ((url) => defaultTintForImage(fetchImpl, url));
    const cachedMetadata = createMetadataCache();
    const cachedTitleLogo = createMetadataCache();

    async function handleBackdropRequest(req, res) {
        const startedAt = Date.now();
        let responseFinished = false;
        debugLog("info", "request.start", {
            method: req && req.method,
            query: debugRequestQuery(req),
        });
        if (res && typeof res.once === "function") {
            res.once("finish", () => {
                responseFinished = true;
                debugLog("info", "request.finish", {
                    status: res.statusCode,
                    duration_ms: Date.now() - startedAt,
                });
            });
            res.once("close", () => {
                if (!responseFinished) {
                    debugLog("warn", "request.closed", {
                        status: res.statusCode,
                        duration_ms: Date.now() - startedAt,
                    });
                }
            });
        }
        res.setHeader("Vary", "Origin");
        res.setHeader("X-Content-Type-Options", "nosniff");
        const origin = req.headers && req.headers.origin;
        if (origin && !allowedOrigins(env).has(origin)) {
            res.setHeader("Cache-Control", "no-store");
            return sendJson(res, 403, { error: "origin_not_allowed" });
        }
        if (origin) res.setHeader("Access-Control-Allow-Origin", origin);
        res.setHeader("Access-Control-Expose-Headers", "Cache-Control, Age, X-Vercel-Cache");
        res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
        res.setHeader("Access-Control-Allow-Headers", "Content-Type");
        if (req.method === "OPTIONS") {
            res.statusCode = 204;
            return res.end();
        }
        if (req.method !== "GET") {
            res.setHeader("Allow", "GET, OPTIONS");
            res.setHeader("Cache-Control", "no-store");
            return sendJson(res, 405, { error: "method_not_allowed" });
        }

        try {
            if (!diagnostics.validOption(req)) throw new ResolverError("invalid_diagnostics", 400);
            const albumValue = requestQueryValue(req, "album");
            const trackValue = requestQueryValue(req, "track");
            const artistValue = requestQueryValue(req, "artist");
            const titleValue = typeof albumValue === "string"
                ? albumValue : requestQueryValue(req, "title");
            if (typeof titleValue !== "string" || !titleValue.trim() || titleValue.length > 180
                    || /[\u0000-\u001F\u007F]/.test(titleValue)) {
                throw new ResolverError("invalid_title", 400, "title is required and must be at most 180 characters");
            }
            if (trackValue !== undefined && (typeof trackValue !== "string" || trackValue.length > 300
                    || /[\u0000-\u001F\u007F]/.test(trackValue))) {
                throw new ResolverError("invalid_title", 400, "track must be at most 300 characters");
            }
            if (artistValue !== undefined && (typeof artistValue !== "string" || artistValue.length > 180
                    || /[\u0000-\u001F\u007F]/.test(artistValue))) {
                throw new ResolverError("invalid_artist", 400,
                    "artist must be at most 180 characters");
            }
            const decodedTitle = decodeMetadataText(titleValue);
            const decodedTrack = decodeMetadataText(trackValue);
            const decodedArtist = decodeMetadataText(artistValue);
            if (!decodedTitle || decodedTitle.length > 180
                    || decodedTrack.length > 300 || decodedArtist.length > 180
                    || /[\u0000-\u001F\u007F]/.test(decodedTitle + decodedTrack + decodedArtist)) {
                throw new ResolverError("invalid_metadata", 400,
                    "decoded metadata is invalid or too long");
            }
            // Decode each field exactly once. A doubly encoded value such as
            // `Caf&amp;eacute;` must stay `Caf&eacute;`, not silently become `Café`.
            const metadata = normalizedTrackMetadata(titleValue, trackValue, artistValue);
            const metadataResolution = metadataResolutionFor(
                decodedTitle, decodedTrack, decodedArtist);
            const titleCandidates = metadataResolution && metadataResolution.title
                ? [metadataResolution.title]
                : backdropTitleCandidatesFor(decodedTitle, decodedTrack, decodedArtist);
            const title = titleCandidates[0];
            if (!title || title.length > 160) {
                throw new ResolverError("invalid_title", 400, "cleaned title is empty or too long");
            }
            const providers = requestedProviders(requestQueryValue(req, "providers"));
            const ratingCountries = requestedRatings(requestQueryValue(req, "ratings"));
            const includeArt = requestedArt(requestQueryValue(req, "art"));
            const alternativesOption = requestQueryValue(req, "backdrops");
            if (alternativesOption !== undefined && alternativesOption !== "0" && alternativesOption !== "1")
                throw new ResolverError("invalid_backdrops", 400, "backdrops must be 0 or 1");
            const includeAlternatives = includeArt && alternativesOption === "1";
            const logoOption = requestQueryValue(req, "logos");
            if (logoOption !== undefined && logoOption !== "0" && logoOption !== "1")
                throw new ResolverError("invalid_logos", 400, "logos must be 0 or 1");
            const includeLogos = includeArt && logoOption === "1";
            const artworkInfoOption = requestQueryValue(req, "artwork_info");
            if (artworkInfoOption !== undefined && artworkInfoOption !== "0" && artworkInfoOption !== "1") {
                throw new ResolverError("invalid_artwork_info", 400, "artwork_info must be 0 or 1");
            }
            const includeArtworkInfo = includeArt && artworkInfoOption === "1";
            const viewport = requestedViewport(requestQueryValue(req, "width"),
                requestQueryValue(req, "height"));
            const requestedHint = requestedMediaHint(requestQueryValue(req, "media_hint"));
            const quotedFromTitle = quotedFromScreenTitle(decodedTrack);
            const quotedAlbumTitle = quotedOriginalMusicTitle(decodedTitle);
            const themeFromTitle = leadingThemeFromTitle(decodedTrack);
            const mainTitleThemeTitles = mainTitleThemeCandidates(decodedTitle, decodedTrack);
            const tvThemeTitle = tvSeriesThemeTitle(decodedTrack);
            const metadataMediaHint = metadataResolution && metadataResolution.hint || "";
            const mediaHint = requestedHint === "auto"
                ? quotedFromTitle ? "screen" : metadataMediaHint || (tvThemeTitle ? "tv" : "")
                    || (themeFromTitle ? "screen" : "")
                    || (mainTitleThemeTitles.length ? "screen" : "")
                    || mediaHintForAlbum(decodedTitle, decodedArtist)
                : requestedHint;
            const rawClientKey = requestQueryValue(req, "client_key");
            const clientKey = typeof rawClientKey === "string" ? rawClientKey.trim() : "";
            if (clientKey.length > 128 || /[\u0000-\u001F\u007F]/.test(clientKey)) {
                throw new ResolverError("invalid_client_key", 400, "client_key is invalid");
            }
            // Metadata-only requests keep title normalization available to every
            // player without contacting an artwork/rating provider.
            if (!includeArt && !ratingCountries.length) {
                const result = {
                    media: null,
                    backdrop: null,
                    source: null,
                    tint: [...WHITE_TINT],
                    metadata,
                };
                res.setHeader("Cache-Control", cacheControl(CACHE_SECONDS));
                return sendJson(res, 200, result);
            }
            const resolverArtist = metadataResolution && metadataResolution.title ? "" : decodedArtist;
            const resolverOptions = {
                ratingCountries,
                includeArt,
                includeAlternatives,
                viewport,
                suppress: !!(metadataResolution && metadataResolution.suppress),
                screenQueries: titleCandidates,
                requireExactScreenMatch: usesExactTrackPrefix(cleanMovieTitle(decodedTitle), decodedArtist)
                    || !!starTrekSeriesAlias(decodedTitle) || !!quotedFromTitle
                    || !!quotedAlbumTitle
                    || !!themeFromTitle
                    || mainTitleThemeTitles.length > 0
                    || !!tvThemeTitle
                    || !!(metadataResolution && metadataResolution.title),
                allowGameTitleExtension:
                    isTrackTitledGameCompilation(cleanMovieTitle(decodedTitle)),
                allowSourceMusicArtistMismatch: isClassicalSourceWork(decodedTrack),
            };
            // The display option is deliberately absent: both HTTP response
            // variants reuse matching/artwork work and any piggybacked logo metadata.
            // Logo-only endpoints have a separate cache under this same identity.
            // Hash credentials so the cache key cannot expose them in diagnostics.
            const key = createHash("sha256").update(JSON.stringify([
                title, providers, providers.includes("fanart") ? clientKey : "", mediaHint,
                resolverArtist, { ...resolverOptions, viewport: includeArt ? {
                    portrait: !!(viewport && viewport.height > viewport.width),
                    uhd: !!(viewport && (viewport.width > 1920 || viewport.height > 1080)),
                } : null },
                env.TMDB_API_KEY, env.TMDB_READ_TOKEN, env.TMDB_API_TOKEN, env.FANART_API_KEY,
                env.STEAMGRIDDB_API_KEY, env.BACKDROP_MEDIA_OVERRIDES,
            ])).digest("hex");
            const ttl = value => !value.media || (includeArt && !value.backdrop)
                ? MISS_CACHE_SECONDS : CACHE_SECONDS;
            const reload = /(?:no-cache|no-store|max-age=0)/i.test(
                req.headers && req.headers["cache-control"] || "");
            const resolved = await diagnostics.cached(cachedMetadata, "metadata", key, () => resolveBackdrop(title,
                providers, clientKey, { env, fetchImpl, tintForImage }, mediaHint,
                resolverArtist, resolverOptions), ttl, reload);
            // Project into a fresh object: stripping a logo must never mutate the
            // common cache or another in-flight client's response.
            const result = { ...resolved, metadata };
            if (!includeAlternatives) delete result.backdrops;
            if (!includeArtworkInfo) delete result.artwork;
            if (includeLogos && !result.logo && result.media) {
                result.logo = await diagnostics.cached(cachedTitleLogo, "logo", key, () => titleLogoForResolvedMedia(
                    fetchImpl, resolved, providers, clientKey, env),
                logo => logo ? CACHE_SECONDS : MISS_CACHE_SECONDS, reload);
                if (!result.logo) delete result.logo;
            } else if (!includeLogos) {
                delete result.logo;
            }
            const shortCache = !result.media || (includeArt && !result.backdrop);
            debugLog("info", "request.resolved", {
                duration_ms: Date.now() - startedAt,
                media: result.media,
                source: result.source,
                has_backdrop: !!result.backdrop,
            });
            res.setHeader("Cache-Control", shortCache
                ? cacheControl(MISS_CACHE_SECONDS, MISS_CACHE_SECONDS, 60)
                : cacheControl(CACHE_SECONDS));
            return sendJson(res, 200, result);
        } catch (error) {
            const known = error instanceof ResolverError;
            debugLog("error", "request.error", {
                duration_ms: Date.now() - startedAt,
                status: known ? error.status : 500,
                error_code: known ? error.code : "internal_error",
                error_name: error && error.name || "Error",
                error_message: error && error.message || "request failed",
                stack: error && error.stack || null,
            });
            res.setHeader("Cache-Control", "no-store");
            return sendJson(res, known ? error.status : 500, {
                error: known ? error.code : "internal_error",
            });
        }
    }

    return function backdropHandler(req, res) {
        const context = { env, requestId: debugRequestId() };
        return diagnostics.runRequest(req, () => debugLogContext.run(context, () => handleBackdropRequest(req, res)));
    };
}

function createTintHandler(options = {}) {
    const env = options.env || process.env;
    const fetchImpl = options.fetchImpl || globalThis.fetch;
    const tintFromBytes = options.tintFromBytes || defaultTintFromBytes;

    async function tintHandler(req, res) {
        res.setHeader("Vary", "Origin");
        res.setHeader("X-Content-Type-Options", "nosniff");
        const origin = req.headers && req.headers.origin;
        if (origin && !allowedOrigins(env).has(origin)) {
            res.setHeader("Cache-Control", "no-store");
            return sendJson(res, 403, { error: "origin_not_allowed" });
        }
        if (origin) res.setHeader("Access-Control-Allow-Origin", origin);
        res.setHeader("Access-Control-Expose-Headers", "Cache-Control, Age, X-Vercel-Cache");
        res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
        res.setHeader("Access-Control-Allow-Headers", "Content-Type");
        if (req.method === "OPTIONS") {
            res.statusCode = 204;
            return res.end();
        }
        if (req.method !== "GET") {
            res.setHeader("Allow", "GET, OPTIONS");
            res.setHeader("Cache-Control", "no-store");
            return sendJson(res, 405, { error: "method_not_allowed" });
        }

        try {
            if (!diagnostics.validOption(req)) throw new ResolverError("invalid_diagnostics", 400);
            const query = req.query || {};
            const keys = Object.keys(query).filter(key => key !== "diagnostics");
            if (keys.length !== 1 || keys[0] !== "url" || typeof query.url !== "string") {
                throw new ResolverError("invalid_image_url", 400, "exactly one image URL is required");
            }
            const tint = await coverTintForUrl(query.url, { env, fetchImpl, tintFromBytes });
            res.setHeader("Cache-Control", cacheControl(0));
            return sendJson(res, 200, { tint });
        } catch (error) {
            const known = error instanceof ResolverError;
            res.setHeader("Cache-Control", "no-store");
            return sendJson(res, known ? error.status : 500, {
                error: known ? error.code : "internal_error",
            });
        }
    }
    return (req, res) => diagnostics.runRequest(req, () => tintHandler(req, res));
}

const handler = createHandler();
const tintHandler = createTintHandler();

module.exports = {
    CACHE_SECONDS,
    MISS_CACHE_SECONDS,
    WHITE_TINT,
    backdropTitleCandidatesFor,
    backdropTitleFor,
    certificationResponse,
    cleanMovieTitle,
    coverTintForUrl,
    createHandler,
    createTintHandler,
    decodeMetadataText,
    handler,
    mediaHintForAlbum,
    normalizedTrackMetadata,
    pickComposerCredit,
    pickExactPerson,
    pickGame,
    pickMedia,
    pickMovie,
    requestQueryValue,
    requestedProviders,
    requestedRatings,
    requestedViewport,
    requestedMediaHint,
    resolveBackdrop,
    tintFromMeans,
    tintPreviewUrl,
    tintHandler,
    trustedCoverTintUrl,
    trustedSteamGridDbUrl,
    trustedTvmazeUrl,
};
