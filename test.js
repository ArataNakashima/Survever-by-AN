// 書き換えロジックの簡易テスト: node test.js
import assert from "node:assert/strict";
import { makeRewriter } from "./rewrite.js";

const { rewriteText, rewriteLocation, resolveTarget } = makeRewriter("survev.io");
const pub = { proto: "https", host: "play.example.com" };

// 本体ドメイン
assert.equal(rewriteText('fetch("https://survev.io/api/site_info")', pub),
  'fetch("https://play.example.com/api/site_info")');
// リージョン（ゲームサーバー）
assert.equal(rewriteText('{"hosts":["na.survev.io"],"useHttps":false}', pub),
  '{"hosts":["play.example.com/_g/na.survev.io"],"useHttps":true}');
assert.equal(rewriteText("wss://eu.survev.io/play", pub),
  "wss://play.example.com/_g/eu.survev.io/play");
// エスケープされたスラッシュ（JSON）
assert.equal(rewriteText('"https:\\/\\/as.survev.io"', pub),
  '"https:\\/\\/play.example.com/_g/as.survev.io"');
// 誤爆しないこと
assert.equal(rewriteText("contact: me@survev.io / notsurvev.io / survev.io.evil.com", pub),
  "contact: me@survev.io / notsurvev.io / survev.io.evil.com");
// リダイレクト
assert.equal(rewriteLocation("https://survev.io/login?x=1", pub), "https://play.example.com/login?x=1");
assert.equal(rewriteLocation("https://discord.com/oauth2", pub), "https://discord.com/oauth2");
// ルーティング / オープンプロキシ防止
assert.deepEqual(resolveTarget("/api/x?y=1"), { host: "survev.io", path: "/api/x?y=1" });
assert.deepEqual(resolveTarget("/_g/na.survev.io/play?gameId=abc"), { host: "na.survev.io", path: "/play?gameId=abc" });
assert.equal(resolveTarget("/_g/evil.com/x"), null);
assert.equal(resolveTarget("/_g/survev.io.evil.com/x"), null);
assert.equal(resolveTarget("/_g/127.0.0.1/x"), null);
console.log("all tests passed");
