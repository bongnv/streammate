import resolve from "@rollup/plugin-node-resolve";
import commonjs from "@rollup/plugin-commonjs";
import typescript from "@rollup/plugin-typescript";
import json from "@rollup/plugin-json";
import terser from "@rollup/plugin-terser";

export default {
    input: "src/index.ts",
    output: {
        file: "dist/app.bundle.js",
        format: "cjs",
        sourcemap: false,
    },
    plugins: [
        typescript(), // translate typescript
        json(),
        resolve(), // tells Rollup how to find usages in node_modules
        commonjs(), // converts to ES modules
        terser(),
    ],
};
