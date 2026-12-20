// node tools/build-zhishiku.mjs --source <book root>
// The only inputs are the six named chapter files. Validate the complete book
// before replacing any shard. No timestamps or machine paths go into the data.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { volumes, verify } from './verify-zhishiku.mjs';

const { values:{ source } } = parseArgs({ options:{ source:{ type:'string' } } });
if (!source) throw Error('用法 node tools/build-zhishiku.mjs --source <书稿根目录>');

const anchors = new Map();
const number = i => String(i).padStart(2,'0');
const anchor = /^<a id="(k-[a0-9-]+)"><\/a>$/;
const heading = /^(#{1,4}) (.+)$/;
const fence = '\x60\x60\x60';

// Consume fenced text as one token, including every newline before the closing
// fence. Outside fences every pair of blocks has exactly one empty line.
function scan(volume) {
  const { filename } = volume;
  const buffer = readFileSync(join(source,'chapters',filename));
  const fail = (line,message) => { throw Error(filename + ':' + line + ' ' + message); };
  const md = buffer.toString('utf8');
  if (!buffer.equals(Buffer.from(md)) || /[\r\uFEFF]/.test(md) || !/[^\n]\n$/.test(md)) {
    fail(1,'需要 UTF-8 无 BOM、纯 LF 和单个末尾换行');
  }
  const lines = md.slice(0,-1).split('\n'), tokens = [];
  for (let pos = 0; pos < lines.length; pos++) {
    const start = pos, line = start + 1;
    const check = (ok,msg,offset = 0) => { if (!ok) fail(line + offset,msg); };
    check(lines[pos],'多余空行');
    if (lines[pos] === fence + 'text') {
      const end = lines.indexOf(fence,pos + 1);
      check(end > pos + 1 && !lines[end + 1],'图体围栏无效');
      tokens.push({ code:lines.slice(pos+1,end).join('\n') + '\n',check });
      pos = end + 1;
      continue;
    }
    while (lines[pos]) pos++;
    const raw = lines.slice(start,pos).join('\n');
    const id = anchor.exec(raw)?.[1];
    if (id) {
      check(!anchors.has(id),'重复锚点 ' + id);
      anchors.set(id,filename);
    }
    tokens.push({ raw,id,check });
  }
  return { ...volume,buffer,tokens };
}

function inline(raw,slot,block,filename,check) {
  const deco = {};
  let plain = '', last = 0;
  for (const m of raw.matchAll(/\*\*([^*\n]+)\*\*|\[([^\]\n]+)\]\(([^)\n]+)\)/g)) {
    plain += raw.slice(last,m.index);
    const start = plain.length;
    plain += m[1] || m[2];
    const span = {start,end:plain.length};
    if (m[1]) {
      (deco.bold ||= []).push(span);
    } else {
      const href = m[3];
      if (href.startsWith('https://')) {
        check(URL.canParse(href) && new URL(href).hostname,'无效引文地址');
        span.url = href;
      } else {
        const parts = /^([^#]*)#(k-[a0-9-]+)$/.exec(href);
        check(parts && anchors.get(parts[2]) === (parts[1] || filename),'书内链接与目标不符 ' + href);
        span.to = parts[2];
      }
      (deco.links ||= []).push(span);
    }
    last = m.index + m[0].length;
  }
  if (last) (block.deco ||= {})[slot] = deco;
  plain += raw.slice(last);
  check(!/\*\*|\]\(/.test(plain),'未解析的行内标记');
  return plain;
}

function parse({id:sectionId,title,filename,tokens}) {
  const aliases = {}, toc = [], units = [], stack = [];
  let current, lead = [];
  for (let pos = 0; pos < tokens.length; pos++) {
    const {raw,id,check} = tokens[pos];
    if (id) {
      if (id === 'k-a-1') {
        check(current?.id === 'k-a' && tokens[pos+1]?.id === 'k-a-1-01','附录别名位置不符');
        aliases[id] = 'k-a';
        continue;
      }
      const h = heading.exec(tokens[++pos]?.raw);
      check(h,'锚点后缺少标题');
      const level = h[1].length, title = h[2];
      const parent = level === 1 ? null : stack[level === 3 && sectionId === 'vol06' ? 1 : level-1];
      check(level === 1 || parent && id.startsWith(parent.id + '-'),'标题层级不符');
      const item = {id,level,title,parent:parent?.id ?? null};
      toc.push(item);
      stack.length = level;
      stack[level] = item;
      if (level < 4) {
        current = {...item,blocks:[]};
        lead.push(current);
      } else {
        current = {id,title,partTitle:stack[2]?.title,chapterTitle:parent.title,lead,blocks:[]};
        if (!stack[2]) delete current.partTitle;
        units.push(current);
        lead = [];
      }
      continue;
    }
    check(current && raw,'正文无上级标题或图体缺图题');
    const key = current.id + '-b' + number(current.blocks.length+1);
    const b = {id:key};
    const text = (value,slot) => inline(value,slot,b,filename,check);
    const lines = raw.split('\n');
    if (raw.startsWith('|')) {
      const grid = lines.map((line,i) => {
        check(/^\|.+\|$/.test(line),'表格行格式无效',i);
        return line.slice(1,-1).split(/(?<!\\)\|/);
      });
      check(grid.length >= 3 && grid[0].length >= 2,'表格缺行或列');
      for (const [i,row] of grid.entries()) check(row.length === grid[0].length,'表格列数不一致',i);
      b.type = 'table';
      b.columns = grid[0].map((v,j) => text(v,key + ':h:' + j));
      b.align = grid[1].map(value => {
        check(/^---:?$/.test(value),'未知表格分隔符',1);
        return value === '---:' ? 'right' : 'left';
      });
      b.rows = grid.slice(2).map((row,i) => {
        const id = key + '-r' + number(i+1);
        return {id,cells:row.map((v,j) => text(v,id + ':c' + j))};
      });
    } else if (/^(- |1\. )/.test(raw)) {
      b.type = 'list';
      b.ordered = raw.startsWith('1.');
      b.items = lines.map((line,j) => {
        const prefix = b.ordered ? (j+1) + '. ' : '- ';
        check(line.startsWith(prefix),'列表编号无效',j);
        return text(line.slice(prefix.length),key + ':i' + j);
      });
    } else if (/^\*\*图5-\d\d　/.test(raw)) {
      check(lines.length === 1 && tokens[pos+1]?.code,'图题后缺少图体');
      b.type = 'figure';
      b.caption = text(raw,key + ':title');
      b.text = tokens[++pos].code;
    } else {
      check(lines.length === 1 && !/^(?:[<#\x60]|>(?! )|\d+\. )/.test(raw),'未知段落结构');
      b.type = 'para';
      b.style = raw.startsWith('来源　') ? 'source' : raw.startsWith('> ') ? 'quote' : 'body';
      b.text = text(b.style === 'quote' ? raw.slice(2) : raw,key);
    }
    current.blocks.push(b);
  }
  return {section:{id:sectionId,title,file:sectionId+'.json',aliases,toc},
    shard:{schemaVersion:1,id:'zhishiku',sectionId,units}};
}

const inputs = volumes.map(scan);
const parsed = inputs.map(parse);
const manifest = {schemaVersion:1,id:'zhishiku',title:'公基知识大全',sections:parsed.map(p => p.section)};
const decoded = verify(manifest,parsed.map(p => p.shard));
for (const [i,file] of inputs.entries()) {
  if (!decoded[i].equals(file.buffer)) throw Error(file.filename + ' 往返验证失败');
}
const dir = new URL('../public/data/zhishiku/',import.meta.url);
mkdirSync(dir,{recursive:true});
for (const {section,shard} of parsed) writeFileSync(new URL(section.file,dir),JSON.stringify(shard) + '\n');
writeFileSync(new URL('manifest.json',dir),JSON.stringify(manifest) + '\n');
console.log('OK zhishiku · 已写入清单和六卷');
