import { Schema, model } from "mongoose";

export const IndexedImdb = model(
    "IndexedImdb",
    new Schema(
        {
            _id: { type: Number, required: true, unique: true, index: true },
            lastIndexedAt: { type: Date, required: true, default: Date.now },
        },
        {
            virtuals: {
                imdbId: {
                    get(): number {
                        return this._id;
                    },
                    set(value: number) {
                        this._id = value;
                    },
                },
            },
        },
    ),
);
