import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";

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
    target: "node24",
    externalsType: "commonjs",
    externalsPresets: { node: true },
    externals: [
        // Exclude all node_modules from bundling
        ({ request }, callback) => {
            // If it's not a relative or absolute path, it's a node_module
            if (
                request &&
                !request.startsWith(".") &&
                !request.startsWith("/")
            ) {
                return callback(null, `commonjs ${request}`);
            }
            callback();
        },
    ],
    plugins: [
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
