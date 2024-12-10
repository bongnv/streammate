import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url); // get the resolved path to the file
const __dirname = path.dirname(__filename); // get the name of the directory

const externalModules = [
    "@aws-sdk/credential-providers",
    "@mongodb-js/zstd",
    "gcp-metadata",
    "kerberos",
    "mongodb-client-encryption",
    "snappy",
    "socks",
    "aws4",
];

export default {
    entry: "./src/index.ts",
    module: {
        rules: [
            {
                test: /\.tsx?$/,
                use: "ts-loader",
                exclude: /node_modules/,
            },
        ],
    },
    resolve: {
        extensions: [".tsx", ".ts", ".js"],
    },
    output: {
        filename: "app.bundle.js",
        path: path.resolve(__dirname, "dist"),
        library: {
            type: "commonjs",
        },
    },
    target: "node20",
    externalsType: "commonjs",
    externals: externalModules,
};
