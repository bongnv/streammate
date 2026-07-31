import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import webpack from "webpack";

const __filename = fileURLToPath(import.meta.url); // get the resolved path to the file
const __dirname = path.dirname(__filename); // get the name of the directory
const OUTPUT_FILE_NAME = "app.bundle.js";
const OUTPUT_DIR = path.resolve(__dirname, "dist");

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
        filename: OUTPUT_FILE_NAME,
        path: OUTPUT_DIR,
        library: {
            type: "commonjs",
        },
    },
    optimization: {
        // MongoDB's connection string parser depends on CommonJS exports from
        // whatwg-url. Production used-export pruning strips one of those exports.
        usedExports: false,
    },
    target: "node24",
    externalsType: "commonjs",
    externalsPresets: { node: true },
    externals: {
        // Native module: must be loaded from node_modules at runtime
        "better-sqlite3": "commonjs better-sqlite3",
        // MongoDB optional dependencies
        kerberos: "commonjs kerberos",
        "@mongodb-js/zstd": "commonjs @mongodb-js/zstd",
        "@aws-sdk/credential-providers":
            "commonjs @aws-sdk/credential-providers",
        "gcp-metadata": "commonjs gcp-metadata",
        snappy: "commonjs snappy",
        socks: "commonjs socks",
        aws4: "commonjs aws4",
        "mongodb-client-encryption": "commonjs mongodb-client-encryption",
    },
    plugins: [
        new webpack.DefinePlugin({
            __BUILD_ADMIN_FRONTEND_ORIGINS__: JSON.stringify(
                process.env.ADMIN_FRONTEND_ORIGINS || "",
            ),
        }),
        {
            apply: (compiler) => {
                if (
                    compiler.options.mode != "development" ||
                    !compiler.options.watch
                ) {
                    return;
                }

                console.log(`Start the server`);
                let sp = null;
                compiler.hooks.done.tap("SpawnDevServer", () => {
                    sp = spawn(
                        `node ${path.join(OUTPUT_DIR, OUTPUT_FILE_NAME)}`,
                        {
                            stdio: "inherit",
                            shell: true,
                        },
                    );
                });
                compiler.hooks.beforeCompile.tap("SpawnDevServer", () => {
                    if (sp) {
                        sp.kill();
                        sp = null;
                    }
                });
            },
        },
    ],
};
