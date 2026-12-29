'use strict';
/* OmarDM auto-update via GitHub Releases (OmarFn/omardm).
   Check: GET api.github.com/repos/OmarFn/omardm/releases/latest
   Install: download OmarDM-Setup-x.y.z.exe asset, verify SHA-256
   against SHA256SUMS.txt asset when present, then launch installer. */
const REPO = 'OmarFn/omardm';
const API_LATEST = `https://api.github.com/repos/${REPO}/releases/latest`;
const RELEASES_PAGE = `https://github.com/${REPO}/releases/latest`;
const SITE = 'https://omarfn.github.io/omardm/';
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
  if(!release||!release.tag_name) return {available:false,current,latest:'',error:'No release found'};
  const latest=String(release.tag_name).replace(/^v/i,'');
  const {setup,sums,ext}=pickAssets(release);
  return {available:compareVersions(latest,current)>0,current,latest,
    name:release.name||release.tag_name,notes:release.body||'',
    page:release.html_url||RELEASES_PAGE,publishedAt:release.published_at||'',
    setup:setup?{name:setup.name,url:setup.browser_download_url,size:setup.size}:null,
    sums:sums?{name:sums.name,url:sums.browser_download_url}:null,
    extension:ext?{name:ext.name,url:ext.browser_download_url}:null};
}
function parseSums(text,name){
  for(const line of String(text||'').split(/\r?\n/)){
    const m=/^([a-f0-9]{64})\s+\*?(.+)$/i.exec(line.trim());
    const base=m[2].trim().replace(/\\/g,'/').split('/').pop().toLowerCase(); if(m&&base===String(name).toLowerCase())return m[1].toLowerCase();
  } return '';
}
module.exports={REPO,API_LATEST,RELEASES_PAGE,SITE,compareVersions,pickAssets,summarize,parseSums};
