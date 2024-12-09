import { RESOLUTION_4K } from "../common/constants";
import {
    Metadata,
    TorrentSource,
    VideoColor,
    VideoCodec,
} from "../model/enriched-torrent";

export function parseMetadata(name: string): Metadata {
    let smallestIndex = name.length - 1;
    const metadata: Metadata = {
        title: name,
        isRemux: false,
        is3D: false,
        source: TorrentSource.UNKNOWN,
        color: VideoColor.SDR,
        videoCodec: VideoCodec.UNKNOWN,
        resolution: 0,
        languages: new Set(),
        fromYear: 0,
        toYear: 0,
        fromEpisode: 0,
        toEpisode: 0,
        fromSeason: 0,
        toSeason: 0,
    };

    for (const parser of PARSERS) {
        smallestIndex = Math.min(smallestIndex, parser(name, metadata));
    }

    metadata.title = name
        .substring(0, smallestIndex)
        .replaceAll(/[[(].*[\])]/g, "")
        .replaceAll(/[-.]\s*$/g, "")
        .replaceAll(/^\s*[-.]/g, "")
        .trim();

    return metadata;
}

type TorrentParser = (name: string, metadata: Metadata) => number;

const PARSERS: TorrentParser[] = [
    // Years
    createIntParser(/\(?\b((?:19[4-9]|20[0-5])[0-9])\b/, (val, metadata) => {
        metadata.fromYear = val;
        metadata.toYear = val;
    }),
    createBiIntParser(
        /\(?\b((?:19[4-9]|20[0-5])[0-9])\s*(?:[- –]|to)\s*((?:19[4-9]|20[0-5])[0-9])\b/,
        (val1, val2, metadata) => {
            metadata.fromYear = val1;
            metadata.toYear = val2;
        },
    ),

    // Sources
    ...createSetParsers(
        [/(\b|_)(HD-?)?T(ELE)?S(YNC)?(\b|_)/i, /\bTS-?Rip\b/i],
        (metadata) => {
            metadata.source = TorrentSource.TS;
        },
    ),
    ...createSetParsers(
        [/\b(?:HD-?)?CAM(?:rip)?\b/i, /\bPreDVDRip\b/i],
        (metadata) => {
            metadata.source = TorrentSource.CAM;
        },
    ),
    ...createSetParsers([/\bDVDRip\b/i, /\bDVD(?:R[0-9])?\b/i], (metadata) => {
        metadata.source = TorrentSource.DVD;
    }),
    createSetParser(/\bDVDScr\b/i, (metadata) => {
        metadata.source = TorrentSource.SCR;
    }),
    ...createSetParsers(
        [/\bBlu-?ray\b/i, /\b(BR|BD)Rip\b/i, /\bBD\b/],
        (metadata) => {
            metadata.source = TorrentSource.BLURAY;
        },
    ),
    ...createSetParsers(
        [/\b(BD|BR)REMUX\b/i, /\bBlu-?ray(?:[\s.]|.+\b)Remux\b/i],
        (metadata) => {
            metadata.source = TorrentSource.BLURAY;
            metadata.isRemux = true;
        },
    ),
    createSetParser(/\bWEB-?(?:DL|Rip)?\b/i, (metadata) => {
        metadata.source = TorrentSource.WEB;
    }),
    createSetParser(/\b(DL|Web)Mux\b/i, (metadata) => {
        metadata.source = TorrentSource.WEB;
        metadata.isRemux = true;
    }),

    // Resolution
    createSetParser(/\b4k\b/i, (metadata) => {
        metadata.resolution = RESOLUTION_4K;
    }),
    createIntParser(/\b([0-9]{3,4})[pi]\b/i, (val, metadata) => {
        metadata.resolution = val;
    }),

    // Quality
    createSetParser(/\b3d\b/i, (metadata) => {
        metadata.is3D = true;
    }),

    // Video codec
    createSetParser(/\bxvid\b/i, (metadata) => {
        metadata.videoCodec = VideoCodec.XVID;
    }),
    createSetParser(/\b[xh]264\b/i, (metadata) => {
        metadata.videoCodec = VideoCodec.X264;
    }),
    createSetParser(/\b([xh]265|hevc)\b/i, (metadata) => {
        metadata.videoCodec = VideoCodec.X265;
    }),

    // Video Color
    createSetParser(/\bHDR(?:10|10\+|10Plus)?\b/i, (metadata) => {
        metadata.color = VideoColor.HDR;
    }),
    ...createSetParsers(
        [/\b(DV|DoVi)\b/i, /\bDolby[\s._-]Vision\b/i],
        (metadata) => {
            metadata.color = VideoColor.DV;
        },
    ),

    // Parse seasons
    ...createIntParsers(
        [
            /\b(?:season|Temporada)[- ]*(\d{1,2})\b/i,
            /(?:\b|_|\[|\()s(\d{1,2})(?:\b|_|\]|\))/i,
        ],
        (val, metadata) => {
            metadata.fromSeason = val;
            metadata.toSeason = val;
        },
    ),
    ...createBiIntParsers(
        [
            /\b(?:season|Temporada|Seasons)\s+(\d{1,2})\s*(?:to|-|\s)\s*(\d{1,2})\b/i,
            /(?:\b|\[)S(\d{2})\s*(?:to|-)?\s*S?(\d{2})(?:\b|\])/i,
        ],
        (val1, val2, metadata) => {
            metadata.fromSeason = val1;
            metadata.toSeason = val2;
        },
    ),

    // Parse episodes
    createBiIntParser(/\bS(\d{2})-?E(\d{2})\b/i, (val1, val2, metadata) => {
        metadata.fromSeason = val1;
        metadata.toSeason = val1;
        metadata.fromEpisode = val2;
        metadata.toEpisode = val2;
    }),
    createTriIntParser(
        /\bS(\d{2})-?E(\d{2})-E?(\d{2})\b/i,
        (val1, val2, val3, metadata) => {
            metadata.fromSeason = val1;
            metadata.toSeason = val1;
            metadata.fromEpisode = val2;
            metadata.toEpisode = val3;
        },
    ),

    // remove fillers
    createSetParser(
        /[-\\s\\.\\(]+\\b(?:TV|Complete|Full) series\\b/i,
        () => {},
    ),
];

function createParser(
    regex: RegExp,
    callback: (match: string, metadata: Metadata) => void,
): TorrentParser {
    return (torrentName, metadata) => {
        const result = regex.exec(torrentName);
        if (result) {
            callback(result[1], metadata);
            return result.index;
        }

        return torrentName.length;
    };
}

function createIntParser(
    regex: RegExp,
    callback: (match: number, metadata: Metadata) => void,
): TorrentParser {
    return createParser(regex, (match, metadata) => {
        const intVal = parseInt(match);
        callback(intVal, metadata);
    });
}

function createBiParser(
    regex: RegExp,
    callback: (match1: string, match2: string, metadata: Metadata) => void,
): TorrentParser {
    return (torrentName, metadata) => {
        const result = regex.exec(torrentName);
        if (result) {
            callback(result[1], result[2], metadata);
            return result.index;
        }

        return torrentName.length;
    };
}

function createTriParser(
    regex: RegExp,
    callback: (
        match1: string,
        match2: string,
        match3: string,
        metadata: Metadata,
    ) => void,
): TorrentParser {
    return (torrentName, metadata) => {
        const result = regex.exec(torrentName);
        if (result) {
            callback(result[1], result[2], result[3], metadata);
            return result.index;
        }

        return torrentName.length;
    };
}

function createBiIntParser(
    regex: RegExp,
    callback: (match1: number, match2: number, metadata: Metadata) => void,
): TorrentParser {
    return createBiParser(regex, (match1, match2, metadata) => {
        const intVal1 = parseInt(match1);
        const intVal2 = parseInt(match2);
        callback(intVal1, intVal2, metadata);
    });
}

function createTriIntParser(
    regex: RegExp,
    callback: (
        match1: number,
        match2: number,
        match3: number,
        metadata: Metadata,
    ) => void,
): TorrentParser {
    return createTriParser(regex, (match1, match2, match3, metadata) => {
        const intVal1 = parseInt(match1);
        const intVal2 = parseInt(match2);
        const intVal3 = parseInt(match3);
        callback(intVal1, intVal2, intVal3, metadata);
    });
}

function createSetParser(
    regex: RegExp,
    callback: (metadata: Metadata) => void,
): TorrentParser {
    return (torrentName, metadata) => {
        const result = regex.exec(torrentName);
        if (result) {
            callback(metadata);
            return result.index;
        }

        return torrentName.length;
    };
}

function createSetParsers(
    regexes: RegExp[],
    callback: (metadata: Metadata) => void,
): TorrentParser[] {
    return regexes.map((regex) => createSetParser(regex, callback));
}

function createIntParsers(
    regexes: RegExp[],
    callback: (val: number, metadata: Metadata) => void,
): TorrentParser[] {
    return regexes.map((regex) => createIntParser(regex, callback));
}

function createBiIntParsers(
    regexes: RegExp[],
    callback: (val1: number, val2: number, metadata: Metadata) => void,
): TorrentParser[] {
    return regexes.map((regex) => createBiIntParser(regex, callback));
}
