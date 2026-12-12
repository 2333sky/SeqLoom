import { build } from "esbuild";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const bundle = await build({
  entryPoints: [resolve(root, "examples/shared-views.ts")],
  bundle: true, minify: true, write: false, target: "es2022",
  platform: "browser", external: ["@resvg/resvg-js"],
});
const panel = (label, palette) => `<section>
  <header><h2>${label}</h2><span>${palette}</span></header>
  <div class="filters"></div><div class="tracks"></div><div class="ruler"></div><div class="matrix"></div>
  <div class="status" role="status">点击单元格查看原始列号</div>
</section>`;
const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>SeqLoom · 双视图示例</title>
<style>
*{box-sizing:border-box}
body{margin:0;background:#f4f6f8;color:#182737;font:14px/1.6 system-ui,sans-serif}
main{max-width:940px;margin:32px auto;padding:0 20px}
h1,h2,p{margin:0}h1{font-size:26px;letter-spacing:-.5px}h2{font-size:17px}
p,.status,label,header span{color:#526274}
section{margin-top:18px;padding:18px 22px;background:white;border:1px solid #dce3e8;border-radius:16px}
header,.sl-row,.sl-column-filter{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
header{justify-content:space-between}header span,output{font:13px ui-monospace,monospace}
.sl-column-filter{margin:14px 0;align-items:end}.sl-column-filter label{flex:1 1 150px;font-size:12px}
input,button{border:1px solid #ccd6dd;border-radius:7px;height:34px;padding:0 10px;background:white;font:inherit;color:inherit}
input{display:block;width:100%;font:14px ui-monospace,monospace;margin-top:3px}
button{cursor:pointer}button:first-child{background:#136560;color:white;border-color:#136560}
button:hover{filter:brightness(.94)}[role=alert]:empty{display:none}[role=alert]{color:#9d3225;width:100%}
.tracks,.ruler{overflow:hidden;line-height:0}.matrix{height:148px;overflow:hidden}.status{font-size:13px;margin-top:6px}
.sl-stage:focus-visible{outline:2px solid #136560;outline-offset:-2px}
</style><main><h1>SeqLoom · 双视图</h1>
<p>两个视图共用 8 行、36 列的合成数据。修改任一视图的列范围，另一个视图保持不变。</p>
${panel("视图 A","Clustal")}${panel("视图 B","Zappo")}</main>
<script>${bundle.outputFiles[0].text.replaceAll("</script>", "<\\/script>")}</script></html>`;
mkdirSync(resolve(root, "dist/studio"), { recursive: true });
writeFileSync(resolve(root, "dist/studio/shared-views.html"), html);
