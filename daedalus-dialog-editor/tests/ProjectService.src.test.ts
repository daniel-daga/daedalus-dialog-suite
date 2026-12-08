/** @jest-environment node */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import ProjectService from '../src/main/services/ProjectService';
import * as iconv from 'iconv-lite';

describe('SRC-backed project indexing (#559)', () => {
  let root: string;
  const write = (name: string, source: string) => {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, source);
    return file;
  };
  beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'project-src-')); });
  afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

  it('excludes reference stubs but still reports duplicate functions in included files', async () => {
    const duplicate = 'FUNC INT Npc_GetActiveSpell(var C_NPC self) { return 0; };\n'.repeat(2);
    const reference = write('Content/AI/Externals.d', duplicate);
    const included = write('Content/Story/Live.d', duplicate);
    write('Content/Gothic.src', '// compilation list\nSTORY\\*.D\n');
    const service = new ProjectService();
    const index = await service.buildProjectIndex(root);
    expect(index.allFiles).toEqual([included]);
    expect(index.parseErrors.map(file => file.filePath)).toEqual([included]);
    expect(index.parseErrors[0].errors.some(error => error.message.includes('Duplicate declaration'))).toBe(true);
    expect(await service.scanDirectory(root)).toContain(reference);
    write('Content/Gothic.src', 'Story\\*.d\nAI\\Externals.d\n');
    const reindexed = await service.buildProjectIndex(root);
    expect(reindexed.allFiles).toContain(reference);
    expect(reindexed.parseErrors).toHaveLength(2);
  });

  it('resolves nested lists, comments, mixed case and separators, and leaves other scopes alone', async () => {
    write('Content/GOTHIC.SRC', '\uFEFF/* files */\r\n"story/sub.src" // nested\r\n');
    write('Content/Story/Sub.src', '..\\Gothic.src\nLive_?.d\n');
    const live = write('Content/Story/Live_A.d', 'func void Included() {};');
    write('Content/Reference.d', 'func void ReferenceOnly() {};');
    const other = write('System/Standalone.d', 'func void Standalone() {};');
    const index = await new ProjectService().buildProjectIndex(root);
    expect(index.allFiles).toEqual([live, other].sort());
    expect(index.functions).toEqual(['INCLUDED', 'STANDALONE']);
  });

  it('keeps the folder scan when no compilation list exists', async () => {
    const file = write('Externals.d', 'func void Reference() {};');
    expect((await new ProjectService().buildProjectIndex(root)).allFiles).toEqual([file]);
  });

  it('keeps the union of separate compilation lists, including Windows-1252 paths', async () => {
    const game = write('Content/Story/Grüße.d', 'func void GameFunction() {};');
    const menu = write('System/Menu/Main.d', 'func void MenuFunction() {};');
    write('Content/Unused.d', 'func void Unused() {};');
    write('System/Unused.d', 'func void UnusedSystem() {};');
    const list = write('Content/Gothic.src', '');
    fs.writeFileSync(list, iconv.encode('Story\\Grüße.d\n', 'windows-1252'));
    write('System/Menu.src', 'Menu\\*.d\nEmpty\\*.d\n');
    const index = await new ProjectService().buildProjectIndex(root);
    expect(index.allFiles).toEqual([game, menu].sort());
    expect(index.functions).toEqual(['GAMEFUNCTION', 'MENUFUNCTION']);
  });

  it('keeps SRC membership despite a SCRIPTBIN header and missing explicit scripts (Beppo regression)', async () => {
    const duplicate = 'FUNC INT Npc_GetActiveSpell(var C_NPC self) { return 0; };\n'.repeat(2);
    const live = write('Content/Story/Live.d', duplicate);
    write('Content/AI/AI_Intern/Externals.d', duplicate);
    write('Content/gothic.src', '_INTERN\\SCRIPTBIN\nAI\\AI_INTERN\\AI_CONSTANTS.D\nSTORY\\Story_Globals.d\nSTORY\\Live.d\n');
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const index = await new ProjectService().buildProjectIndex(root);
      expect(index.allFiles).toEqual([live]);
      expect(index.parseErrors.map(file => file.filePath)).toEqual([live]);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('AI_CONSTANTS.D'));
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('Story_Globals.d'));
      expect(warn.mock.calls.some(([message]) => String(message).includes('indexing all scripts'))).toBe(false);
    } finally { warn.mockRestore(); }
  });

  it.each(['..\\outside.src', 'Missing.src'])(
    'does not hide errors for an unresolved or unsafe compilation entry: %s', async entry => {
      write('Gothic.src', entry + '\n');
      const file = write('Broken.d', 'func int Broken() { return 0; };\n'.repeat(2));
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const index = await new ProjectService().buildProjectIndex(root);
        expect(index.allFiles).toEqual([file]);
        expect(index.parseErrors).toHaveLength(1);
        expect(warn).toHaveBeenCalled();
      } finally { warn.mockRestore(); }
    });

  describe('scoped fallback (#569)', () => {
    let warn: jest.SpyInstance;
    beforeEach(() => { warn = jest.spyOn(console, 'warn').mockImplementation(() => {}); });
    afterEach(() => { warn.mockRestore(); });

    it('falls back only inside the scope of the list that cannot be resolved', async () => {
      write('Content/Gothic.src', 'Missing.src\nStory\\Live.d\n');
      const live = write('Content/Story/Live.d', 'func void Live() {};');
      const unlisted = write('Content/Unlisted.d', 'func void Unlisted() {};');
      write('System/Menu.src', 'Menu\\*.d\n');
      const menu = write('System/Menu/Main.d', 'func void MenuFunction() {};');
      write('System/Unused.d', 'func void UnusedSystem() {};');
      const index = await new ProjectService().buildProjectIndex(root);
      expect(index.allFiles).toEqual([live, unlisted, menu].sort());
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('Missing.src'));
    });

    it('keeps the outer list when a nested list cannot be resolved', async () => {
      write('Content/Gothic.src', 'Story\\Sub.src\nAI\\Used.d\n');
      write('Content/Story/Sub.src', '..\\..\\..\\outside.src\nLive.d\n');
      const live = write('Content/Story/Live.d', 'func void Live() {};');
      const storyUnlisted = write('Content/Story/Unlisted.d', 'func void StoryUnlisted() {};');
      const used = write('Content/AI/Used.d', 'func void Used() {};');
      write('Content/AI/Reference.d', 'func void Reference() {};');
      const index = await new ProjectService().buildProjectIndex(root);
      expect(index.allFiles).toEqual([used, live, storyUnlisted].sort());
    });

    it('also distrusts the folder a missing nested list would have governed', async () => {
      write('Content/Gothic.src', '..\\System\\Extra.src\n');
      const content = write('Content/Any.d', 'func void Any() {};');
      write('System/Menu.src', 'Menu\\*.d\n');
      const menu = write('System/Menu/Main.d', 'func void MenuFunction() {};');
      const maybeExtra = write('System/Extra/Maybe.d', 'func void Maybe() {};');
      const index = await new ProjectService().buildProjectIndex(root);
      expect(index.allFiles).toEqual([content, maybeExtra, menu].sort());
    });

    it('reads a leading separator as relative to the list, as the engine concatenates paths (#584)', async () => {
      write('Content/Gothic.src', '\\Story\\Live.d\n/Story/Other.d\n');
      const live = write('Content/Story/Live.d', 'func void Live() {};');
      const other = write('Content/Story/Other.d', 'func void Other() {};');
      write('Content/Reference.d', 'func void Reference() {};');
      const index = await new ProjectService().buildProjectIndex(root);
      expect(index.allFiles).toEqual([live, other].sort());
      expect(warn).not.toHaveBeenCalled();
    });

    it('skips a script entry outside the project and keeps the rest of its list', async () => {
      write('Content/Gothic.src', '..\\..\\Elsewhere\\Shared.d\n..\\..\\*.d\nStory\\Live.d\n');
      const live = write('Content/Story/Live.d', 'func void Live() {};');
      write('Content/Reference.d', 'func void Reference() {};');
      const index = await new ProjectService().buildProjectIndex(root);
      expect(index.allFiles).toEqual([live]);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('Shared.d'));
      expect(warn.mock.calls.some(([message]) => String(message).includes('indexing all scripts'))).toBe(false);
    });
  });

  describe('lists the engine reaches from its roots (#577)', () => {
    let warn: jest.SpyInstance;
    beforeEach(() => { warn = jest.spyOn(console, 'warn').mockImplementation(() => {}); });
    afterEach(() => { warn.mockRestore(); });

    it('ignores a list no root names, and says so', async () => {
      write('Content/Gothic.src', 'Story\\Live.d\n');
      const live = write('Content/Story/Live.d', 'func void Live() {};');
      write('Content/Backup/Gothic_backup.src', 'Old.d\n');
      write('Content/Backup/Old.d', 'func void Old() {};');
      const index = await new ProjectService().buildProjectIndex(root);
      expect(index.allFiles).toEqual([live]);
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(/Gothic_backup\.src.*no compilation root/));
    });

    it('follows a nested list from a root, and the system roots beside Gothic.src', async () => {
      write('Content/Gothic.src', 'Story\\Story.src\n');
      write('Content/Story/Story.src', 'Live.d\n');
      const live = write('Content/Story/Live.d', 'func void Live() {};');
      // Beside the root list: the engine resolves a nested list's entries
      // against the nested list's own folder (#584).
      write('Content/Live.d', 'func void Live() {};');
      write('System/Camera.src', 'Camera\\*.d\n');
      const camera = write('System/Camera/Cam.d', 'func void Cam() {};');
      write('System/Unused.d', 'func void Unused() {};');
      const index = await new ProjectService().buildProjectIndex(root);
      expect(index.allFiles).toEqual([live, camera].sort());
      expect(warn).not.toHaveBeenCalled();
    });

    it('keeps the union of every list when none of them is a known root', async () => {
      // A mod that renamed its content root ([FILES] Game= in its .ini): the
      // editor cannot tell which list the engine starts from, and an unknown
      // root must not hide scripts.
      write('Content/MyMod.src', 'Story\\Live.d\n');
      const live = write('Content/Story/Live.d', 'func void Live() {};');
      write('Content/Extra/Extra.src', 'More.d\n');
      const more = write('Content/Extra/More.d', 'func void More() {};');
      write('Content/Unlisted.d', 'func void Unlisted() {};');
      const index = await new ProjectService().buildProjectIndex(root);
      expect(index.allFiles).toEqual([live, more].sort());
    });
  });

  it('indexes every script under a list it cannot read (#569, #577)', async () => {
    const { resolveSourceMembership } = await import('../src/main/utils/sourceFiles');
    const list = write('Content/Gothic.src', 'Story\\Live.d\n');
    const files = ['Content/Story/Live.d', 'Content/Unlisted.d', 'Outside.d'].map(name => write(name, ''));
    const readFile = fs.promises.readFile;
    const spy = jest.spyOn(fs.promises, 'readFile').mockImplementation((async (file: fs.PathLike, ...rest: unknown[]) => {
      if (String(file) === list) throw new Error('EACCES: permission denied');
      return (readFile as (...args: unknown[]) => Promise<Buffer>)(file, ...rest);
    }) as typeof fs.promises.readFile);
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const isSource = await resolveSourceMembership(root, files, [list]);
      expect(files.filter(isSource)).toEqual(files);
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(/cannot read the SRC list.*EACCES/));
    } finally {
      spy.mockRestore();
      warn.mockRestore();
    }
  });

  describe('one walk, one lookup per literal entry (#573)', () => {
    it('reads each directory once and reports an outside link once', async () => {
      write('Content/Gothic.src', 'Story\\*.d\n');
      const live = write('Content/Story/Live.d', 'func void Live() {};');
      const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'project-src-outside-'));
      fs.symlinkSync(outside, path.join(root, 'Linked'), 'dir');
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
      const readdir = jest.spyOn(fs.promises, 'readdir');
      try {
        const index = await new ProjectService().buildProjectIndex(root);
        expect(index.allFiles).toEqual([live]);
        const read = readdir.mock.calls.map(([dir]) => String(dir)).sort();
        expect(read).toEqual([root, path.join(root, 'Content'), path.join(root, 'Content', 'Story')].sort());
        expect(warn.mock.calls.filter(([message]) => String(message).includes('outside the project folder'))).toHaveLength(1);
      } finally {
        readdir.mockRestore();
        warn.mockRestore();
        fs.rmSync(outside, { recursive: true, force: true });
      }
    });

    it('does not compile a pattern for a literal entry', async () => {
      const { resolveSourceMembership } = await import('../src/main/utils/sourceFiles');
      const list = write('Gothic.src', 'A.d\nSub\\B.D\nSub\\C_*.d\n');
      const files = ['A.d', 'Sub/b.d', 'Sub/C_1.d', 'Sub/Other.d'].map(name => write(name, ''));
      const RealRegExp = RegExp;
      const compiled: string[] = [];
      const spy = jest.spyOn(global, 'RegExp').mockImplementation(((source: string, flags?: string) => {
        compiled.push(String(source));
        return new RealRegExp(source, flags);
      }) as never);
      try {
        const isSource = await resolveSourceMembership(root, files, [list]);
        expect(files.filter(isSource)).toEqual(files.slice(0, 3));
        // A script that appears later is judged by the same lists.
        expect(isSource(path.join(root, 'Sub', 'c_2.D'))).toBe(true);
        expect(isSource(path.join(root, 'Sub', 'D.d'))).toBe(false);
      } finally { spy.mockRestore(); }
      expect(compiled).toHaveLength(1);
    });
  });

  describe('membership outlives the index build (#568)', () => {
    it('answers for one file with the decision the last build made', async () => {
      const service = new ProjectService();
      const reference = write('Content/AI/Externals.d', 'func void Reference() {};');
      const live = write('Content/Story/Live.d', 'func void Live() {};');
      const list = write('Content/Gothic.src', 'STORY\\*.D\n');
      // Nothing is known before a build, and unknown must not hide a file.
      expect(service.isProjectSource(reference)).toBe(true);
      await service.buildProjectIndex(root);
      expect(service.isProjectSource(live)).toBe(true);
      expect(service.isProjectSource(reference)).toBe(false);
      // A script added later is judged by the same lists.
      expect(service.isProjectSource(path.join(root, 'Content', 'Story', 'Added.d'))).toBe(true);
      expect(service.isProjectSource(path.join(root, 'Content', 'AI', 'Added.d'))).toBe(false);
      expect(service.isProjectSource(path.join(os.tmpdir(), 'Elsewhere.d'))).toBe(true);
      fs.writeFileSync(list, 'Story\\*.d\nAI\\Externals.d\n');
      await service.buildProjectIndex(root);
      expect(service.isProjectSource(reference)).toBe(true);
    });
  });
});
