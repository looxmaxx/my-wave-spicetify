const fs = require('node:fs');
const path = require('node:path');
const parts = ['sources','rank','feedback','queue','ui','main'];
const source = parts.map(name => fs.readFileSync(path.join(__dirname,'src',name+'.js'),'utf8')).join('\n');
fs.writeFileSync(path.join(__dirname,'my-wave.js'),'/* My Wave - local personal recommendations for Spicetify */\n(()=>{\n"use strict";\nconst MW={};\n'+source+'\n})();\n','utf8');
console.log('Built my-wave.js');
