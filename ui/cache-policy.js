/* Disposable view data only. Drafts and authoritative records never use this cache. */
(function(root){
  class ViewCache extends Map {
    constructor(limit=4){super();this.limit=limit;}
    get(key){if(!super.has(key))return undefined;const value=super.get(key);super.delete(key);super.set(key,value);return value;}
    set(key,value){super.delete(key);super.set(key,value);while(this.size>this.limit)super.delete(this.keys().next().value);return this;}
  }
  if(typeof module!=='undefined')module.exports={ViewCache};
  else root.ViewCache=ViewCache;
})(globalThis);
