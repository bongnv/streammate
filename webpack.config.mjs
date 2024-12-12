import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";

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
    plugins: [
        {
            apply: (compiler) => {
                let isStarted = false;
                compiler.hooks.done.tap("SpawnNodemon", () => {
                    if (!isStarted) {
                        isStarted = true;
                        spawn("nodemon dist/app.bundle.js --watch dist", {
                            stdio: "inherit",
                            shell: true,
                        });
                    }
                });
            },
        },
    ],
};
