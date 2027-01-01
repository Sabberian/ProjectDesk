const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { relative } = require('../lib/review-scope-manifest.cjs');
const { cleanRecipe } = require('../lib/tools-config.cjs');

test('schema 1 can retain only exact task notes already in the review', () => {
  const note = 'notes/tasks/task-1/report.md';
  assert.equal(relative(note, true, [note]), note);
  assert.throws(() => relative(note, false, [note]));
  assert.throws(() => relative(note, true, ['notes/tasks/task-1']));
  assert.throws(() => relative('notes/tasks/task-1/other.md', true, [note]));
  for (const path of ['notes/tasks/../private', 'notes/tasks/.history/a', 'notes/tasks/a:b']) {
    assert.throws(() => relative(path, true, [path]));
  }
});

test('recipe form saves numeric output caps and restores them when edited', async () => {
  const handlers = {};
  const noop = () => {};
  let form, submit, saved;
  const ui = {
    state: {project: {root:'project'}}, window:{desk:{on:noop}},
    bind:noop, content:noop, render:noop, navigate:noop, options:noop, esc:String,
    on: (name, event, fn) => { handlers[name] = fn; },
    formModal: (title, html, save) => { form = html; submit = save; },
    api: async (method, root, kind, recipe) => {
      assert.equal(method, 'saveTool');
      assert.equal(kind, 'recipe');
      saved = cleanRecipe(recipe);
      return {recipes:[saved]};
    }
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('../ui/tools.js'),'utf8'), ui);
  ui.bind();
  handlers['#add-recipe']();
  assert.match(form, /name="outputMB"[^>]*value="200"/);
  assert.match(form, /name="outputFiles"[^>]*value="2000"/);
  ui.render = noop;
  const data = new Map(Object.entries({name:'Version',id:'check',command:'java',args:'["-version"]',
    workspaceMB:'16',outputMB:'1',outputFiles:'20'}));
  await submit(data);
  assert.equal(saved.outputMB, 1);
  assert.equal(saved.outputFiles, 20);
  assert.equal(saved.network, false);
  handlers['[data-edit-recipe]'](null,{dataset:{editRecipe:'check'}});
  assert.match(form, /name="outputMB"[^>]*value="1"/);
  assert.match(form, /name="outputFiles"[^>]*value="20"/);
  for (const [key, value] of [['outputFiles','0'],['outputMB','513'],['outputFiles','1.5']]) {
    await assert.rejects(submit(new Map([...data,[key,value]])), new RegExp(key));
  }
});
