import { padZero } from "../common/utils";
import { MediaMetaInfo } from "../model/media-info";

export const keywordBySeason = (mediaMetaInfo: MediaMetaInfo) =>
    `${mediaMetaInfo.name}+S${padZero(mediaMetaInfo.mediaInfo.season || 0, 2)}`;
export const keywordByEpisode = (mediaMetaInfo: MediaMetaInfo) =>
    `${mediaMetaInfo.name}+S${padZero(mediaMetaInfo.mediaInfo.season || 0, 2)}E${padZero(mediaMetaInfo.mediaInfo.episode || 0, 2)}`;
export const keywordByNameOnly = (mediaMetaInfo: MediaMetaInfo) =>
    mediaMetaInfo.name;
