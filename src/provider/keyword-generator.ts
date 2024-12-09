import { padZero } from "../common/utils";
import { MediaMetaInfo } from "../model/media-info";

export type KeywordFunc = (mediaMetaInfo: MediaMetaInfo) => string;

export const keywordBySeason: KeywordFunc = (mediaMetaInfo: MediaMetaInfo) =>
    `${mediaMetaInfo.name}+S${padZero(mediaMetaInfo.mediaInfo.season || 0, 2)}`;
export const keywordByEpisode: KeywordFunc = (mediaMetaInfo: MediaMetaInfo) =>
    `${mediaMetaInfo.name}+S${padZero(mediaMetaInfo.mediaInfo.season || 0, 2)}E${padZero(mediaMetaInfo.mediaInfo.episode || 0, 2)}`;
export const keywordByNameOnly: KeywordFunc = (mediaMetaInfo: MediaMetaInfo) =>
    mediaMetaInfo.name;
export const keywordByNameAndYear: KeywordFunc = (
    mediaMetaInfo: MediaMetaInfo,
) => `${mediaMetaInfo.name} ${mediaMetaInfo.fromYear}`;
