// Prepare a public-only website snapshot from a successful WeCom export.
// This script never publishes or modifies the source spreadsheet.
const fs = require('fs');
const path = require('path');
const https = require('https');
const {execFileSync} = require('child_process');
const base = __dirname;
const cli = process.env.WECOM_CLI_PATH || path.join(base, 'wecom-cli/node_modules/@wecom/cli/bin/wecom.js');
const url = 'https://doc.weixin.qq.com/smartsheet/s3_AdoAEQbzABQCNGbO5ciJGSIOPhS07';
const out = process.env.SYNC_OUTPUT || path.join(base, 'sync-preview');
const template = process.env.SYNC_TEMPLATE || path.join(base,'PageforCCN-main/people.html');
const text = v => typeof v === 'string' ? v : Array.isArray(v) ? v.map(x => x.text || x.title || '').join('') : '';
const esc = v => String(v).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const safeUrl = v => { try { const u = new URL(v); return ['https:', 'http:'].includes(u.protocol) ? u.href : ''; } catch {return ''} };
const linkify = value => { const s=String(value); const pattern=/https?:\/\/[^\s<>"']+/g; let result='',last=0,m; while((m=pattern.exec(s))){result+=esc(s.slice(last,m.index));const href=safeUrl(m[0]);result+=href?`<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(m[0])}</a>`:esc(m[0]);last=pattern.lastIndex;}return result+esc(s.slice(last)); };
const paperRole = (entry,name) => {
  if (/^\s*\[(?:一作|第一作者|共同一作|共一作|first author|co-first author)\]/i.test(entry)) return true;
  const parts=name.trim().split(/\s+/); if(parts.length<2)return false;
  const surname=parts[parts.length-1].replace(/[^a-z-]/gi,''), given=parts[0].replace(/[^a-z]/gi,'');
  if(!surname||!given)return false;
  const normalized=entry.replace(/^\s*(?:\d{4}\s*\|\s*)?(?:conference abstract:\s*)?/i,'').trim();
  const quote=s=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  return new RegExp(`^(?:${quote(surname)}\\s*,?\\s+${quote(given[0])}(?:\\.|\\b)|${quote(given)}\\s+${quote(surname)}\\b)`, 'i').test(normalized);
};
const stripRole = s => s.replace(/^\s*\[(?:一作|第一作者|共同一作|共一作|first author|co-first author)\]\s*/i,'');
const download = (u, dest) => new Promise((resolve, reject) => {
  const parsed = new URL(u);
  if (parsed.protocol !== 'https:' || !['wdcdn.qpic.cn'].includes(parsed.hostname)) return reject(Error('Unexpected photo host'));
  https.get(u, {timeout:10000}, res => {
    if (res.statusCode !== 200 || !/^image\/(jpeg|png|webp)$/i.test(res.headers['content-type'] || '')) {res.resume(); return reject(Error('Photo download failed'));}
    const chunks=[]; let size=0;
    res.on('data', c=>{size+=c.length; if(size>10*1024*1024) res.destroy(Error('Photo too large')); else chunks.push(c)});
    res.on('end',()=>{const b=Buffer.concat(chunks); const type=res.headers['content-type'].split('/')[1].toLowerCase(); const target=dest+'.'+(type==='jpeg'?'jpg':type); fs.writeFileSync(target,b); resolve(path.basename(target));});
    res.on('error',reject);
  }).on('error',reject);
});
async function main(){
  // Include all pages and reject incomplete or suspicious exports before touching output.
  let records=[], start=0, total;
  do {
    const raw=execFileSync(process.execPath,[cli,'smartsheet','records','list','--docid',url,'--sheet-title','成员资料','--type','records','--limit','100','--start',String(start)],{encoding:'utf8',timeout:30000,windowsHide:true});
    const j=JSON.parse(raw); if(j.errcode!==0 || !Array.isArray(j.records)) throw Error('WeCom read failed');
    total=j.total; records.push(...j.records); if(!j.records.length) break; start+=j.records.length;
  } while(records.length<total);
  if(!Number.isInteger(total)||records.length!==total||total<10||new Set(records.map(r=>r.record_id)).size!==total) throw Error('Incomplete or suspicious export; no output generated');
  const original=fs.readFileSync(template,'utf8');
  const photos={}; for(const m of original.matchAll(/<img src="([^"]+)" alt="([^"]+)" class="member-photo">/g)) photos[m[2]]=m[1];
  fs.mkdirSync(path.join(out,'assets/images/members'),{recursive:true});
  const groups=new Map();
  for(const record of records){
    const v=record.values||{}, name=text(v['姓名（原网站）']).trim(), role=text(v['身份（原网站，待核对）']).trim();
    if(!name||!role||!/^[a-zA-Z0-9_-]+$/.test(record.record_id)) throw Error('A record has no name or role');
    let photo=photos[name]||'';
    if(photo && (!/^assets\/images\/[a-zA-Z0-9_./-]+$/.test(photo) || photo.includes('..') || !fs.existsSync(path.join(path.dirname(template),photo)))) photo='';
    const img=v['照片（自行填写）'];
    if(Array.isArray(img)&&img.length){if(!img[0].imageUrl)throw Error('Photo has no download URL'); const file=await download(img[0].imageUrl,path.join(out,'assets/images/members',record.record_id));photo='assets/images/members/'+file;}
    const line=(title,value)=>value?`<p><strong>${esc(title)}:</strong><br>${esc(value).replace(/\r?\n/g,'<br>')}</p>`:'';
    const initials=name.split(/\s+/).filter(Boolean).slice(0,2).map(part=>Array.from(part)[0]).join('').toUpperCase();
    const avatar=photo?`<img src="${esc(photo)}" alt="${esc(name)}" class="member-photo">`:`<div class="member-photo member-photo-placeholder" aria-hidden="true">${esc(initials)}</div>`;
    let card=`    <div class="member-card">\n      ${avatar}\n      <h4>${esc(name)}</h4>\n      <p><em>${esc(role)}</em></p>\n`;
    const papers=text(v['论文（原网站）']).trim();
    const entries=papers.split(/\r?\n/).map(p=>p.trim()).filter(Boolean), first=entries.filter(p=>paperRole(p,name)), other=entries.filter(p=>!paperRole(p,name));
    const items=arr=>`<ol>${arr.map(p=>`<li>${linkify(stripRole(p))}</li>`).join('')}</ol>`;
    const paperMarkup=entries.length?`<div class="member-publications"><strong>Publications:</strong>${first.length?items(first):''}${other.length?`<details><summary>Show other publications (${other.length})</summary>${items(other)}</details>`:''}</div>`:'';
    card+=line('Research',text(v['研究方向或简介（原网站）']))+paperMarkup+line('Patents',text(v['专利']))+line('Software',text(v['软件（原网站）']));
    const code=v['代码链接（自行填写）']; const rawLink=typeof code==='string'?code:Array.isArray(code)?(code[0]?.link||code[0]?.url):(code?.url||code?.link); const link=safeUrl(rawLink||'');
    if(link)card+=`<p><strong>Code:</strong> <a href="${esc(link)}" rel="noopener noreferrer">${esc(link)}</a></p>`;
    const email=text(v['公开邮箱（自行填写）']).trim(); if(email && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email))card+=`<p><strong>Email:</strong> <a href="mailto:${esc(email)}">${esc(email)}</a></p>`;
    card+='\n    </div>'; if(!groups.has(role))groups.set(role,[]); groups.get(role).push(card);
  }
  const content=[...groups].map(([role,cards])=>`  <section>\n    <h2>${esc(role)}</h2>\n${cards.join('\n')}\n  </section>`).join('\n\n');
  const mainPattern=/<main class="container onecol">[\s\S]*?<\/main>/;
  if(!mainPattern.test(original))throw Error('Page template missing');
  const result=original.replace(mainPattern,`<main class="container onecol">\n${content}\n</main>`);
  fs.writeFileSync(path.join(out,'people.html'),result,'utf8'); console.log(JSON.stringify({records:records.length,photos:fs.readdirSync(path.join(out,'assets/images/members')).length,preview:out}));
}
main().catch(e=>{console.error(e.message);process.exitCode=1});
