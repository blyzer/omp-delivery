#!/bin/sh
# Coverage-guided fuzzing of the shell reader. Jazzer.js does not instrument ES
# modules, so the reader is bundled to CommonJS first. Run from a scratch copy:
#   npm i @jazzer.js/core@2 esbuild && sh jazzer.sh /path/to/omp-delivery
set -e
npx esbuild "$1/packages/core/shell.js" --bundle --platform=node --format=cjs --outfile=shell.cjs
printf '%s\n' 'const { calls } = require("./shell.cjs");' 'module.exports.fuzz = (data) => { calls(data.toString()); };' > target.js
mkdir -p corpus && printf 'gh pr create' > corpus/seed
npx jazzer target corpus --sync -i shell -- -max_total_time=90 -max_len=400 -timeout=5
