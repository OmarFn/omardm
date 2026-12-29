'use strict';
const HOME='https://www.google.com/';
function normalizeInput(raw){
 const s=String(raw||'').trim(); if(!s)return HOME;
 if(/^https?:\/\//i.test(s))return s;
 if(/^[\w-]+(\.[\w-]+)+([/:?#].*)?$/.test(s)&&!/\s/.test(s))return 'https://'+s;
 return 'https://www.google.com/search?q='+encodeURIComponent(s);
}
function isSafeUrl(u){try{return ['http:','https:'].includes(new URL(u).protocol)}catch{return false}}
function cleanTitle(t,u){return String(t||'').trim().slice(0,180)||(()=>{try{return new URL(u).hostname}catch{return 'New Tab'}})()}
module.exports={HOME,normalizeInput,isSafeUrl,cleanTitle};
