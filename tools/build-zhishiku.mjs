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
const anchor = /^<a id="(k-[a-z0-9-]+|fig-5-\d\d)"><\/a>$/;
const heading = /^(#{1,5}) (.+)$/;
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
  // Fifteen statutory document types are both links and bold terms.
  for (const m of raw.matchAll(/\*\*([^*\n]+)\*\*|\[[^\]\n]+\]\([^) \n]+\)/g)) {
    plain += raw.slice(last,m.index);
    const start = plain.length;
    const content = m[1] || m[0];
    const link = /^\[([^\]]+)\]\(([^#]*)#(k-[a-z0-9-]+)\)$/.exec(content);
    plain += link ? link[1] : content;
    const span = {start,end:plain.length};
    if (m[1]) (deco.bold ||= []).push(span);
    if (link) {
      check(anchors.get(link[3]) === (link[2] || filename),'书内链接与目标不符 ' + content);
      (deco.links ||= []).push({...span,to:link[3]});
    }
    last = m.index + m[0].length;
  }
  if (last) (block.deco ||= {})[slot] = deco;
  plain += raw.slice(last);
  check(!/\*\*|\]\(/.test(plain),'未解析的行内标记');
  return plain;
}

function parse({id:sectionId,title,filename,tokens}) {
  const aliases = {}, figures = {}, toc = [], units = [], stack = [];
  let current, lead = [];
  for (let pos = 0; pos < tokens.length; pos++) {
    const {id,check} = tokens[pos];
    let {raw} = tokens[pos];
    if (id?.startsWith('fig-')) {
      check(current?.chapterTitle && sectionId === 'vol05','图锚位置不符');
      raw = tokens[++pos]?.raw;
      check(raw?.startsWith('**图' + id.slice(4) + '　'),'图锚与题注不符');
      figures[id] = current.id;
    } else if (id) {
      if (id === 'k-a-1') {
        check(current?.id === 'k-a' && tokens[pos+1]?.id === 'k-a-1-01','附录别名位置不符');
        aliases[id] = 'k-a';
        continue;
      }
      const h = heading.exec(tokens[++pos]?.raw);
      check(h,'锚点后缺少标题');
      const level = h[1].length, title = h[2];
      const parent = level === 1 ? null : stack[level === 3 && sectionId === 'vol06' ? 1 : level-1];
      const kind = level === 4 && /^第[一二三四五六七八九十百]+节　/.test(title) ? 'section'
        : [null,'volume','part','chapter','unit','unit'][level];
      check(level === 1 || parent && parent.kind !== 'unit','标题层级不符');
      const item = {id,level,kind,title,parent:parent?.id ?? null};
      toc.push(item);
      stack.length = level;
      stack[level] = item;
      if (kind !== 'unit') {
        current = {...item,blocks:[]};
        lead.push(current);
      } else {
        current = {id,title,chapterTitle:stack[3].title,lead,blocks:[]};
        if (stack[2]) current.partTitle = stack[2].title;
        if (level === 5) current.sectionTitle = parent.title;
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
    } else if (raw.startsWith('1. ')) {
      b.type = 'list';
      b.ordered = true;
      b.items = lines.map((line,j) => {
        const prefix = (j+1) + '. ';
        check(line.startsWith(prefix),'列表编号无效',j);
        return text(line.slice(prefix.length),key + ':i' + j);
      });
    } else if (raw.startsWith('> ')) {
      check(lines.length >= 3 && lines.length % 2 === 1,'提示框段落有误');
      b.type = 'note';
      b.tag = text(lines[0].slice(2),key + ':title');
      b.items = [];
      for (let i = 2; i < lines.length; i += 2) {
        check(lines[i-1] === '>' && lines[i].startsWith('> '),'提示框缺少分隔行',i);
        b.items.push(text(lines[i].slice(2),key + ':i' + b.items.length));
      }
    } else if (/^\*\*图5-\d\d　/.test(raw)) {
      check(id && lines.length === 1 && tokens[pos+1]?.code,'图题缺少锚点或图体');
      b.type = 'figure';
      b.anchor = id;
      b.caption = text(raw,key + ':title');
      b.text = tokens[++pos].code;
    } else {
      check(lines.length === 1 && !/^(?:[<#\x60]|>(?! )|\d+\. )/.test(raw),'未知段落结构');
      b.type = 'para';
      b.text = text(raw,key);
      b.style = b.text === '【考点精析】' ? 'analysis'
        : /^\*\*(?:[一二三四五六七八九十]+、|（[一二三四五六七八九十]+）)[^*]+\*\*$/.test(raw) ? 'minor' : 'body';
    }
    current.blocks.push(b);
  }
  return {section:{id:sectionId,title,file:sectionId+'.json',aliases,figures,toc},
    shard:{schemaVersion:2,id:'zhishiku',sectionId,units}};
}

const inputs = volumes.map(scan);
const parsed = inputs.map(parse);
const manifest = {schemaVersion:2,id:'zhishiku',title:'公基知识大全',sections:parsed.map(p => p.section)};
const decoded = verify(manifest,parsed.map(p => p.shard));
for (const [i,file] of inputs.entries()) {
  if (!decoded[i].equals(file.buffer)) throw Error(file.filename + ' 往返验证失败');
}
const dir = new URL('../public/data/zhishiku/',import.meta.url);
mkdirSync(dir,{recursive:true});
for (const {section,shard} of parsed) writeFileSync(new URL(section.file,dir),JSON.stringify(shard) + '\n');
writeFileSync(new URL('manifest.json',dir),JSON.stringify(manifest) + '\n');
console.log('OK zhishiku · 已写入清单和六卷');
