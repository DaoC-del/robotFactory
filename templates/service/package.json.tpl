{
  "name": "@rf/svc-__NAME__",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "exports": {
    ".": { "source": "./src/index.ts", "types": "./dist/index.d.ts", "default": "./dist/index.js" }
  },
  "dependencies": { "@rf/common": "*", "@rf/sdk": "*" },
  "devDependencies": { "@rf/bus": "*" }
}
