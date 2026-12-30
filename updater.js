'use strict';
/* OmarDM auto-update via GitHub Releases (OmarFn/omardm).
   Check: GET api.github.com/repos/OmarFn/omardm/releases/latest
   Install: download OmarDM-Setup-x.y.z.exe asset, verify SHA-256
   against SHA256SUMS.txt asset when present, then launch installer. */
const REPO = 'OmarFn/omardm';
const API_LATEST = `https://api.github.com/repos/${REPO}/releases/latest`;
const RELEASES_PAGE = `https://github.com/${REPO}/releases/latest`;
const SITE = 'https://omarfn.github.io/omardm/';
const LATEST_PAGE = `https://github.com/${REPO}/releases/latest`;
/* GitHub's API returns HTTP 403 when a request has no User-Agent, and
   unauthenticated API calls are also rate-limited to 60/hour per IP
   (another 403). So: always send an explicit User-Agent + Accept, and
   prefer the non-API /releases/latest redirect (not rate-limited) for
   the version check, using the API only as a fallback. */
function userAgent(version){return `OmarDM/${version||'0.0.0'} (+https://github.com/${REPO})`;}
function githubHeaders(version){return {
  'User-Agent': userAgent(version),
  'Accept': 'application/vnd.github+json',
  'X-GitHub-Api-Version': '2022-11-28',
};}
function isValidTag(tag){return /^v?\d+\.\d+\.\d+$/.test(String(tag||'').trim());}
function tagFromLocation(loc){
  const m=/\/releases\/tag\/([^/?#]+)/.exec(String(loc||''));
  if(!m)return '';
  let t; try{t=decodeURIComponent(m[1]);}catch{return '';}
  return isValidTag(t)?t:'';
}
function safeSetupName(name){
  const base=String(name||'').replace(/\\/g,'/').split('/').pop();
  return /^OmarDM-Setup-\d+\.\d+\.\d+\.exe$/i.test(base)?base:'';
}
function assetUrl(tag,name){return `https://github.com/${REPO}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(name)}`;}
/* Release assets follow a fixed naming scheme (see release.yml), so a
   tag alone is enough to build the download/checksum URLs without
   touching the rate-limited API. */
function summarizeTag(tag,current){
  if(!isValidTag(tag)) return {available:false,current,latest:'',error:'Invalid release tag'};
  const latest=String(tag).replace(/^v/i,'');
  const t='v'+latest;
  return {available:compareVersions(latest,current)>0,current,latest,
    name:'OmarDM '+t,notes:'',
    page:`https://github.com/${REPO}/releases/tag/${t}`,publishedAt:'',
    setup:{name:`OmarDM-Setup-${latest}.exe`,url:assetUrl(t,`OmarDM-Setup-${latest}.exe`),size:0},
    sums:{name:'SHA256SUMS.txt',url:assetUrl(t,'SHA256SUMS.txt')},
    extension:{name:`OmarDM-Extension-${latest}.zip`,url:assetUrl(t,`OmarDM-Extension-${latest}.zip`)}};
}
function parseVersion(v){return String(v||'').replace(/^v/i,'').split(/[.+-]/).map(x=>parseInt(x,10)||0);}
function compareVersions(a,b){const x=parseVersion(a),y=parseVersion(b);for(let i=0;i<Math.max(x.length,y.length);i++){if((x[i]||0)!==(y[i]||0))return (x[i]||0)>(y[i]||0)?1:-1;}return 0;}
function pickAssets(release){
  const assets=(release&&release.assets)||[];
  const setup=assets.find(a=>/^OmarDM-Setup-.*\.exe$/i.test(a.name))||assets.find(a=>/\.exe$/i.test(a.name))||null;
  const sums=assets.find(a=>/^SHA256SUMS(\.txt)?$/i.test(a.name))||null;
  const ext=assets.find(a=>/Extension.*\.zip$/i.test(a.name))||null;
  return {setup,sums,ext};
}
function summarize(release,current){
  if(!release||!isValidTag(release.tag_name)) return {available:false,current,latest:'',error:'No valid release found'};
  const latest=String(release.tag_name).replace(/^v/i,'');
  const {setup,sums,ext}=pickAssets(release);
  return {available:compareVersions(latest,current)>0,current,latest,
    name:release.name||release.tag_name,notes:release.body||'',
    page:release.html_url||RELEASES_PAGE,publishedAt:release.published_at||'',
    setup:(setup&&safeSetupName(setup.name))?{name:safeSetupName(setup.name),url:setup.browser_download_url,size:setup.size}:null,
    sums:sums?{name:sums.name,url:sums.browser_download_url}:null,
    extension:ext?{name:ext.name,url:ext.browser_download_url}:null};
}
function parseSums(text,name){
  for(const line of String(text||'').split(/\r?\n/)){
    const m=/^([a-f0-9]{64})\s+\*?(.+)$/i.exec(line.trim());
    if(!m)continue;
    const base=m[2].trim().replace(/\\/g,'/').split('/').pop().toLowerCase(); if(base===String(name).toLowerCase())return m[1].toLowerCase();
  } return '';
}
module.exports={isValidTag,safeSetupName,REPO,API_LATEST,RELEASES_PAGE,LATEST_PAGE,SITE,userAgent,githubHeaders,tagFromLocation,assetUrl,summarizeTag,compareVersions,pickAssets,summarize,parseSums};
