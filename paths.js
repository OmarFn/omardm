'use strict';
const fs=require('fs'),path=require('path');
function isFile(p){try{return !!p&&fs.statSync(p).isFile()}catch{return false}}
function isDir(p){try{return !!p&&fs.statSync(p).isDirectory()}catch{return false}}
// Resolve a download's real file on disk. Handles: relative yt-dlp
// Destination paths, merged-extension changes (.webm -> .mp4/.mkv),
// leftover .part / .fNNN stream names, restored items with empty
// filepath, and files sitting in dir under filename / [id] pattern.
function resolveItemFile(item, fallbackDir=''){
  if(!item) return '';
  const dirs=[item.dir,fallbackDir].filter(Boolean);
  const cands=[];
  const push=p=>{if(p&&!cands.includes(p))cands.push(p)};
  if(item.filepath){push(item.filepath); if(!path.isAbsolute(item.filepath))dirs.forEach(d=>push(path.join(d,item.filepath)));}
  if(item.partPath){push(item.partPath.replace(/\.omardm\.part$/,''));push(item.partPath.replace(/\.part$/,''));}
  dirs.forEach(d=>{if(item.filename)push(path.join(d,item.filename))});
  for(const c of [...cands]){
    const noPart=c.replace(/\.part$/,'').replace(/\.f[\w-]+\.(mp4|webm|mkv|m4a|mp3)$/i,'.$1');
    push(noPart);
    for(const ext of ['.mp4','.mkv','.webm','.mov','.m4a','.mp3','.ts'])
      push(noPart.replace(/\.[^.\\/]+$/,ext));
  }
  for(const c of cands) if(isFile(c)) return c;
  // Scan download dir: exact filename, else newest file containing
  // the [video-id] tag or the filename stem.
  const stem=item.filename?item.filename.replace(/\.[^.]+$/,''):'';
  const idTag=/\[([\w-]{6,})\]/.exec(item.filename||'');
  for(const d of dirs){
    if(!isDir(d))continue;
    let names=[];try{names=fs.readdirSync(d)}catch{continue}
    const files=names.map(n=>path.join(d,n)).filter(isFile)
      .filter(p=>!/\.(part|omardm\.part|ytdl|json)$/i.test(p));
    let hit=files.find(p=>path.basename(p)===item.filename);
    if(!hit&&idTag)hit=files.filter(p=>path.basename(p).includes('['+idTag[1]+']'))
      .sort((a,b)=>fs.statSync(b).mtimeMs-fs.statSync(a).mtimeMs)[0];
    if(!hit&&stem&&stem.length>3)hit=files.filter(p=>path.basename(p).startsWith(stem))
      .sort((a,b)=>fs.statSync(b).mtimeMs-fs.statSync(a).mtimeMs)[0];
    if(hit)return hit;
  }
  return '';
}
function resolveItemDir(item,fallbackDir=''){
  const f=resolveItemFile(item,fallbackDir);
  if(f)return path.dirname(f);
  for(const d of [item&&item.dir,fallbackDir]) if(d&&isDir(d))return d;
  return (item&&item.dir)||fallbackDir||'';
}
module.exports={resolveItemFile,resolveItemDir,isFile,isDir};
