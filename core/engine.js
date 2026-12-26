/* TermLens 共享内核：词表匹配与本地解释
 * 无依赖、无网络、只做纯文本扫描；浏览器扩展与 DSH 插件共用同一份代码。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TermLensEngine = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var VERSION = '0.2.1';
  var ASCII_WORD = /[A-Za-z0-9_]/;

  function escapeRegExp(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function normalizeKey(value) {
    return String(value).toLowerCase();
  }

  function describeSurface(surface) {
    var pattern = escapeRegExp(surface);
    if (ASCII_WORD.test(surface.charAt(0))) pattern = '(?<![A-Za-z0-9_])' + pattern;
    if (ASCII_WORD.test(surface.charAt(surface.length - 1))) pattern = pattern + '(?![A-Za-z0-9_])';
    return pattern;
  }

  /**
   * @param {Array<{id: string, term: string, aliases?: string[], definition: string, category?: string}>} glossary
   */
  function createTermLens(glossary) {
    if (!Array.isArray(glossary) || glossary.length === 0) {
      throw new Error('TermLens: glossary 必须是非空数组');
    }

    var byId = new Map();
    var surfaceToId = new Map();
    var surfaces = [];

    glossary.forEach(function (entry, position) {
      if (!entry || typeof entry !== 'object') throw new Error('TermLens: 词表第 ' + position + ' 项不是对象');
      if (typeof entry.id !== 'string' || !entry.id.trim()) throw new Error('TermLens: 词表第 ' + position + ' 项缺少 id');
      if (typeof entry.term !== 'string' || !entry.term.trim()) throw new Error('TermLens: 词条 ' + entry.id + ' 缺少 term');
      if (typeof entry.definition !== 'string' || !entry.definition.trim()) throw new Error('TermLens: 词条 ' + entry.id + ' 缺少 definition');
      if (byId.has(entry.id)) throw new Error('TermLens: 重复的 id "' + entry.id + '"');

      var copy = {
        id: entry.id,
        term: entry.term,
        aliases: Array.isArray(entry.aliases) ? entry.aliases.slice() : [],
        definition: entry.definition,
        category: typeof entry.category === 'string' ? entry.category : ''
      };
      byId.set(copy.id, copy);

      var names = [copy.term].concat(copy.aliases);
      names.forEach(function (name) {
        if (typeof name !== 'string' || !name.trim()) throw new Error('TermLens: 词条 ' + entry.id + ' 含有空的别名');
        var key = normalizeKey(name);
        var owner = surfaceToId.get(key);
        if (owner !== undefined && owner !== copy.id) {
          throw new Error('TermLens: 词面 "' + name + '" 同时属于 ' + owner + ' 与 ' + copy.id);
        }
        if (owner === copy.id) return;
        surfaceToId.set(key, copy.id);
        surfaces.push({ display: name, key: key, entryId: copy.id });
      });
    });

    // 同一位置多个词面时优先最长词面（如“模型微调”优于“模型”、“GitHub”优于“Git”）。
    surfaces.sort(function (a, b) {
      return b.display.length - a.display.length;
    });
    var source = surfaces.map(function (item) { return describeSurface(item.display); }).join('|');
    // 词表在实例生命周期内不变，正则只编译一次；每次扫描前重置 lastIndex。
    var regex = new RegExp(source, 'giu');

    function scan(text) {
      if (typeof text !== 'string' || text.length === 0) return [];
      regex.lastIndex = 0;
      var matches = [];
      var found;
      while ((found = regex.exec(text)) !== null) {
        if (found[0].length === 0) {
          regex.lastIndex += 1;
          continue;
        }
        var entryId = surfaceToId.get(normalizeKey(found[0]));
        if (entryId !== undefined) {
          matches.push({
            start: found.index,
            end: found.index + found[0].length,
            term: found[0],
            entryId: entryId
          });
        }
      }
      return matches;
    }

    function explain(input, fallbackTerm) {
      var entryId = input;
      var term = fallbackTerm;
      if (input && typeof input === 'object') {
        entryId = input.entryId;
        term = input.term;
      }
      var entry = byId.get(entryId);
      if (!entry) {
        return {
          title: typeof term === 'string' ? term : '',
          oneLiner: '本地词表暂未收录该术语。',
          source: 'none',
          category: ''
        };
      }
      return {
        title: entry.term,
        oneLiner: entry.definition,
        source: 'glossary',
        category: entry.category
      };
    }

    function lookup(text) {
      if (typeof text !== 'string') return null;
      var entryId = surfaceToId.get(normalizeKey(text.trim()));
      return entryId === undefined ? null : getEntry(entryId);
    }

    function getEntry(entryId) {
      var entry = byId.get(entryId);
      if (!entry) return null;
      return {
        id: entry.id,
        term: entry.term,
        aliases: entry.aliases.slice(),
        definition: entry.definition,
        category: entry.category
      };
    }

    function listEntries() {
      var out = [];
      byId.forEach(function (entry) { out.push(getEntry(entry.id)); });
      return out;
    }

    function stats() {
      return { entries: byId.size, surfaces: surfaces.length };
    }

    return {
      version: VERSION,
      scan: scan,
      lookup: lookup,
      explain: explain,
      getEntry: getEntry,
      listEntries: listEntries,
      stats: stats
    };
  }

  return {
    version: VERSION,
    createTermLens: createTermLens
  };
});
