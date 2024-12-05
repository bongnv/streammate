import { Schema, model } from "mongoose";

export const IndexedTorrent = model(
    "IndexedTorrent",
    new Schema(
        {
            _id: { type: String, require: true, unique: true, index: true },
            imdbId: { type: Number, required: true },
            name: { type: String, required: true },
            seeders: { type: Number, required: true },
            size: { type: Number, required: true },
            updatedAt: { type: Date, required: true, default: Date.now },
        },
        {
            virtuals: {
                hash: {
                    get(): string {
                        return this._id;
                    },
                    set(value: string) {
                        this._id = value;
                    },
                },
            },
        },
    ),
);
