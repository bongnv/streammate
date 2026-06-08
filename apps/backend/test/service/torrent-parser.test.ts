import {
    TorrentSource,
    VideoCodec,
    VideoColor,
} from "../../src/model/enriched-torrent";
import { parseMetadata } from "../../src/service/torrent-parser";

test("should parse movies", () => {
    let result = parseMetadata(
        "Mad Max Fury Road 2015 2160P DV HDR10Plus Ai Enhanced H265 TrueHD Atmos 7 1 RIFE 4 15 60fps DirtyHip",
    );
    expect(result.resolution).toBe(2160);
    expect(result.fromYear).toBe(2015);
    expect(result.title).toBe("Mad Max Fury Road");
    expect(result.color).toBe(VideoColor.DV);

    result = parseMetadata(
        "Furiosa.A.Mad.Max.Saga.2024.MULTi.VF2.HDR.2160p.WEB.H265-FW",
    );
    expect(result.resolution).toBe(2160);
    expect(result.fromYear).toBe(2024);
    expect(result.title).toBe("Furiosa.A.Mad.Max.Saga");
    expect(result.color).toBe(VideoColor.HDR);

    result = parseMetadata(
        "The Wild Robot (2024) 2160p H265 HDR10 DV EAC3 iTA EnG sub EnG AsPiDe MIRCrew.mkv",
    );
    expect(result.source).toBe(TorrentSource.UNKNOWN);

    result = parseMetadata(
        "Как отделаться от парня за 10 дней / How to Lose a Guy in 10 Days (2003) BDRip 1080р | D P P2",
    );
    expect(result.resolution).toBe(1080);

    result = parseMetadata(
        "Venom.The.Last.Dance.2024.DUAL-AUDiO.SPA-ENG.2160p.WEB-DL.DV.DDP5.1.Atmos.HDR10Plus.H.265-DMnT",
    );
    expect(result.videoCodec).toBe(VideoCodec.X265);
    expect(result.color).toBe(VideoColor.DV);
    expect(result.source).toBe(TorrentSource.WEB);
});

test("should parse series", () => {
    let result = parseMetadata(
        "Malcolm In The Middle S07E02 MULTi 1080p WEB H264-NERO EZTV",
    );
    expect(result.resolution).toBe(1080);
    expect(result.source).toBe(TorrentSource.WEB);
    expect(result.fromEpisode).toBe(2);
    expect(result.toEpisode).toBe(2);
    expect(result.fromSeason).toBe(7);
    expect(result.toSeason).toBe(7);

    result = parseMetadata(
        "House M.D. (2004) The Complete Series [1080p] [BD] [x265] [pseudo]",
    );
    expect(result.source).toBe(TorrentSource.BLURAY);

    result = parseMetadata(
        "Love Your Enemy (Korean: 사랑은 외나무다리에서) - 2024 - S01-E04",
    );
    expect(result.title).toBe("Love Your Enemy");
    expect(result.fromSeason).toBe(1);
    expect(result.fromEpisode).toBe(4);
    expect(result.fromYear).toBe(2024);

    result = parseMetadata("Marry You (Korean : 결혼해YOU) - 2024 S01-E07,08");
    expect(result.title).toBe("Marry You");
    expect(result.fromSeason).toBe(1);
    expect(result.fromEpisode).toBe(7);
    expect(result.toEpisode).toBe(8);
    expect(result.fromYear).toBe(2024);

    result = parseMetadata("Dr House Saison 1 FRENCH HDTV");
    expect(result.fromSeason).toBe(1);
    expect(result.title).toBe("Dr House");
    expect(result.source).toBe(TorrentSource.HDTV);

    result = parseMetadata(
        "Agatha All Along S01 2160p DSNP WEB-DL DV HDR H 265",
    );
    expect(result.title).toBe("Agatha All Along");
    expect(result.videoCodec).toBe(VideoCodec.X265);
    expect(result.color).toBe(VideoColor.DV);
    expect(result.source).toBe(TorrentSource.WEB);
    expect(result.isRemux).toBe(true);
    expect(result.fromSeason).toBe(1);

    result = parseMetadata(
        "Stranger.Things.Season.2.S02.1080p.WEBRip.5.1.HEVC.x265-GIRAYS",
    );
    expect(result.title).toBe("Stranger.Things");
    expect(result.fromSeason).toBe(2);
    expect(result.resolution).toBe(1080);
    expect(result.source).toBe(TorrentSource.WEB);
    expect(result.videoCodec).toBe(VideoCodec.X265);
});
