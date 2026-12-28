// Builds the single-file app.
//   node build.js
// Output:
//   dist/index.html     full page, ready for GitHub Pages, Netlify or Vercel
//   dist/artifact.html  the same page without the <html>/<head>/<body> wrapper
const fs = require('fs');
const path = require('path');

const read = (f) => fs.readFileSync(path.join(__dirname, 'src', f), 'utf8');
const template = read('template.html');
const css = read('style.css');
const engine = read('engine.js');
const app = read('app.js');
const conflicts = read('conflicts.js');
const replies = read('replies.js');
const ai = read('ai.js');

for (const [name, src] of [['engine.js', engine], ['app.js', app], ['conflicts.js', conflicts], ['replies.js', replies], ['ai.js', ai]]) {
  if (/<\/script/i.test(src)) throw new Error(name + ' contains </script, which would end the inline script early');
}

const [headPart, bodyPart] = template.split(/<!--BODY-->/);
const head = headPart.replace('<!--HEAD-->', '').replace('/*STYLE*/', () => css);
const body = bodyPart.replace('/*ENGINE*/', () => engine).replace('/*CONFLICTS*/', () => conflicts).replace('/*REPLIES*/', () => replies).replace('/*AI*/', () => ai).replace('/*APP*/', () => app);

const full = '<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n' +
  '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">\n' +
  head.trim() + '\n</head>\n<body>\n' + body.trim() + '\n</body>\n</html>\n';
const fragment = head.trim() + '\n' + body.trim() + '\n';

fs.mkdirSync(path.join(__dirname, 'dist'), { recursive: true });
fs.writeFileSync(path.join(__dirname, 'dist', 'index.html'), full);
fs.writeFileSync(path.join(__dirname, 'dist', 'artifact.html'), fragment);
console.log('Built dist/index.html (' + Math.round(full.length / 1024) + ' KB) and dist/artifact.html');
