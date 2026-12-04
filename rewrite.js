// ホスト名の書き換えロジック（server.js から使用）
//
//   survev.io          -> <プロキシのホスト>
//   na.survev.io       -> <プロキシのホスト>/_g/na.survev.io   （ゲームサーバー用）
//
// クライアントは "wss://" + host + "/play?gameId=..." のように文字列連結で
// 接続先を作るため、host にパスを含めても正しい URL になります。

export const GAME_PREFIX = "/_g/";

export function makeRewriter(upstream) {
  const esc = upstream.replace(/\./g, "\\.");

  // 直前が引用符 or スラッシュのときだけ置換する（"foo@survev.io" 等の誤爆を避ける）
  const hostRe = new RegExp(
    "(?<=[\"'`/])((?:[a-z0-9-]+\\.)*)" + esc + "(?::\\d+)?(?![A-Za-z0-9-]|\\.[A-Za-z0-9])",
    "gi",
  );
  const locRe = new RegExp(
    "^(?:https?:)?//((?:[a-z0-9-]+\\.)*)" + esc + "(?::\\d+)?(?=[/?#]|$)",
    "i",
  );

  const isApex = (label) => !label || label === "www";

  /** HTML / JS / JSON / CSS 本文の書き換え */
  function rewriteText(text, pub) {
    let out = text.replace(hostRe, (_m, sub) => {
      const label = sub.replace(/\.$/, "").toLowerCase();
      if (isApex(label)) return pub.host;
      return pub.host + GAME_PREFIX + label + "." + upstream;
    });
    // 公開側が https なら wss を使わせる（http のローカルテスト時は ws）
    out = out.replace(/("useHttps"\s*:\s*)(true|false)/g, `$1${pub.proto === "https"}`);
    return out;
  }

  /** Location ヘッダ（リダイレクト）の書き換え */
  function rewriteLocation(loc, pub) {
    const m = loc.match(locRe);
    if (!m) return loc;
    const label = m[1].replace(/\.$/, "").toLowerCase();
    const base =
      `${pub.proto}://${pub.host}` +
      (isApex(label) ? "" : GAME_PREFIX + label + "." + upstream);
    return base + loc.slice(m[0].length);
  }

  /** /_g/<host>/... を解決。許可外ホストは null（オープンプロキシ化を防ぐ） */
  function resolveTarget(url) {
    if (!url.startsWith(GAME_PREFIX)) return { host: upstream, path: url };
    const rest = url.slice(GAME_PREFIX.length);
    const cut = rest.search(/[/?]/);
    const host = (cut < 0 ? rest : rest.slice(0, cut)).toLowerCase();
    let path = cut < 0 ? "/" : rest.slice(cut);
    if (path.startsWith("?")) path = "/" + path;
    const ok =
      /^[a-z0-9.-]+$/.test(host) && (host === upstream || host.endsWith("." + upstream));
    return ok ? { host, path } : null;
  }

  return { rewriteText, rewriteLocation, resolveTarget };
}
