import { describe, it, expect } from '@jest/globals';
import type { NpcDefinition, NpcStatement } from '../src/shared/types';
import { npcBodyRequest, resolveNpcVisual, withEdits } from '../src/renderer/npc/npcVisual';

const range = { startIndex: 0, endIndex: 0 };
const call = (name: string, args: string[]): NpcStatement => ({
  kind: 'call', name, args, text: '', range, argsRange: range,
});
const npc = (...statements: NpcStatement[]): NpcDefinition => ({
  name: 'BAU_900_Onar', parent: 'Npc_Default', closingBraceIndex: 0, statements,
});

const CONSTANTS: Record<string, number> = { MALE: 0, FEMALE: 1, NO_ARMOR: -1, BODYTEX_N: 1, FACE_N_WEAK_ORRY: 42 };
const lookup = (name: string) => CONSTANTS[name.toUpperCase()];

const EXPLICIT = [
  call('Mdl_SetVisual', ['self', '"HUMANS.MDS"']),
  call('Mdl_SetVisualBody', ['self', '"hum_body_Naked0"', 'BodyTex_N', '2', '"Hum_Head_Bald"', '12', '0', 'NO_ARMOR']),
];

describe('resolveNpcVisual', () => {
  it('reads the engine calls, resolving constants through the project', () => {
    expect(resolveNpcVisual(npc(...EXPLICIT), lookup)).toEqual({
      ok: true,
      visual: {
        model: 'HUMANS.MDS',
        bodyMesh: 'hum_body_Naked0',
        bodyTexture: 1,
        skinColor: 2,
        headMesh: 'Hum_Head_Bald',
        headTexture: 12,
        teethTexture: 0,
        armor: null,
        scale: [1, 1, 1],
        notes: [],
      },
    });
  });

  it('keeps the armour instance', () => {
    const body = call('Mdl_SetVisualBody', ['self', '"hum_body_Naked0"', '0', '0', '"Hum_Head_Bald"', '0', '0', 'ITAR_Vlk_H']);
    const result = resolveNpcVisual(npc(EXPLICIT[0], body), lookup);
    expect(result.ok && result.visual.armor).toBe('ITAR_Vlk_H');
  });

  it('lets the later call win, as the engine runs them in order', () => {
    const later = call('Mdl_SetVisualBody', ['self', '"Hum_Body_Babe0"', '4', '0', '"Hum_Head_Babe"', '137', '0', 'NO_ARMOR']);
    const result = resolveNpcVisual(npc(...EXPLICIT, later), lookup);
    expect(result.ok && result.visual.bodyMesh).toBe('Hum_Body_Babe0');
  });

  it('says a constant the project does not define is why it cannot draw', () => {
    const body = call('Mdl_SetVisualBody', ['self', '"hum_body_Naked0"', 'BodyTex_Mod', '0', '"Hum_Head_Bald"', '0', '0', 'NO_ARMOR']);
    expect(resolveNpcVisual(npc(EXPLICIT[0], body), lookup))
      .toEqual({ ok: false, reason: 'BodyTex_Mod is not a known integer constant' });
  });

  // Fatness is deferred (#310): the preview draws the body unfattened, so a
  // value it cannot evaluate is no reason not to draw.
  it('does not read Mdl_SetModelFatness, even one it could not evaluate', () => {
    const result = resolveNpcVisual(npc(...EXPLICIT, call('Mdl_SetModelFatness', ['self', 'FAT_ONAR'])), lookup);
    expect(result.ok).toBe(true);
    expect(result.ok && 'fatness' in result.visual).toBe(false);
  });

  it('draws nothing without a model or a body, and says which is missing', () => {
    expect(resolveNpcVisual(npc(EXPLICIT[1]), lookup)).toEqual({ ok: false, reason: 'No Mdl_SetVisual call' });
    expect(resolveNpcVisual(npc(EXPLICIT[0]), lookup)).toEqual({ ok: false, reason: 'No Mdl_SetVisualBody call' });
  });

  it('reads a Mdl_SetModelScale, and is at scale 1 without one', () => {
    const scaled = resolveNpcVisual(npc(...EXPLICIT, call('Mdl_SetModelScale', ['self', '0.9', '1', '1.2'])), lookup);
    expect(scaled.ok && scaled.visual.scale).toEqual([0.9, 1, 1.2]);
    const plain = resolveNpcVisual(npc(...EXPLICIT), lookup);
    expect(plain.ok && plain.visual.scale).toEqual([1, 1, 1]);
    expect(plain.ok && plain.visual.notes).toEqual([]);
  });
});

describe('resolveNpcVisual through retail B_SetNpcVisual', () => {
  const strength = (value: string): NpcStatement => ({
    kind: 'field', field: 'attribute', index: 'ATR_STRENGTH', value, text: '', range, valueRange: range,
  });
  const helper = (gender: string, bodyTex = 'BodyTex_N') =>
    call('B_SetNpcVisual', ['self', gender, '"Hum_Head_Fatbald"', 'Face_N_Weak_Orry', bodyTex, 'ITAR_Vlk_H']);

  it('draws a man on the male naked body with skin and teeth 0', () => {
    const result = resolveNpcVisual(npc(strength('50'), helper('MALE')), lookup);
    expect(result).toEqual({
      ok: true,
      visual: {
        model: 'HUMANS.MDS',
        bodyMesh: 'hum_body_Naked0',
        bodyTexture: 1,
        skinColor: 0,
        headMesh: 'Hum_Head_Fatbald',
        headTexture: 42,
        teethTexture: 0,
        armor: 'ITAR_Vlk_H',
        scale: [1, 1, 1],
        notes: [],
      },
    });
  });

  it('makes a weak man narrow and a strong one broad, by the strength set before the call', () => {
    const weak = resolveNpcVisual(npc(strength('49'), helper('MALE')), lookup);
    expect(weak.ok && weak.visual.scale).toEqual([0.9, 1, 1]);
    const strong = resolveNpcVisual(npc(strength('101'), helper('MALE')), lookup);
    expect(strong.ok && strong.visual.scale).toEqual([1.1, 1, 1]);
    const edge = resolveNpcVisual(npc(strength('100'), helper('MALE')), lookup);
    expect(edge.ok && edge.visual.scale).toEqual([1, 1, 1]);
    // Between 50 and 100 the helper sets no scale, so an earlier one stands.
    const kept = resolveNpcVisual(
      npc(call('Mdl_SetModelScale', ['self', '1', '1.2', '1']), strength('100'), helper('MALE')), lookup);
    expect(kept.ok && kept.visual.scale).toEqual([1, 1.2, 1]);
  });

  it('says so when the strength that sets the width is not known where the helper runs', () => {
    // Set after the call, as the Farim reference warns against — the helper saw
    // whatever strength the prototype left, which a preview cannot know.
    const late = resolveNpcVisual(npc(helper('MALE'), strength('20')), lookup);
    expect(late.ok && late.visual.scale).toEqual([1, 1, 1]);
    expect(late.ok && late.visual.notes).toEqual([
      'Width assumed normal: strength is not a known value where B_SetNpcVisual runs',
    ]);
  });

  it('draws a woman on the female body, moving a male body texture to its female variant', () => {
    const result = resolveNpcVisual(npc(strength('10'), helper('FEMALE')), lookup);
    expect(result.ok && result.visual.bodyMesh).toBe('Hum_Body_Babe0');
    expect(result.ok && result.visual.bodyTexture).toBe(5);
    // No width scaling for women, whatever the strength.
    expect(result.ok && result.visual.scale).toEqual([1, 1, 1]);
    expect(result.ok && result.visual.notes).toEqual([]);

    const own = resolveNpcVisual(npc(helper('FEMALE', '10')), lookup);
    expect(own.ok && own.visual.bodyTexture).toBe(10);
  });

  it('lets engine calls after the helper overwrite what it set', () => {
    const result = resolveNpcVisual(npc(helper('MALE'), ...EXPLICIT, call('Mdl_SetModelScale', ['self', '1', '1', '1'])), lookup);
    expect(result.ok && result.visual.bodyTexture).toBe(1);
    expect(result.ok && result.visual.headMesh).toBe('Hum_Head_Bald');
    expect(result.ok && result.visual.notes).toEqual([]);
  });
});

describe('npcBodyRequest', () => {
  const VISUAL = {
    model: 'HUMANS.MDS', bodyMesh: 'hum_body_Naked0', bodyTexture: 1, skinColor: 0,
    headMesh: 'Hum_Head_Bald', headTexture: 12, teethTexture: 0, armor: 'ITAR_Vlk_H',
    scale: [0.9, 1, 1] as [number, number, number], notes: [],
  };
  const ITEMS: Record<string, string> = {
    ITAR_VLK_H: 'INSTANCE ITAR_Vlk_H (C_Item)\n{\n\tvisual = "ItAr_Vlk_H.3ds";\n\tvisual_change = "Armor_Vlk_H.asc";\n};',
    ITAR_BROKEN: 'INSTANCE ITAR_Broken (C_Item)\n{\n\tvisual = "ItAr_Broken.3ds";\n};',
    ITMW_SWORD: 'INSTANCE ITMW_1H_SWORD_01 (C_Item)\n{\n\tvisual = "ItMw_1h_Sword_01.3DS";\n};',
    ITMW_BROKEN: 'INSTANCE ITMW_Broken (C_Item)\n{\n\tmainflag = ITEM_KAT_NF;\n};',
    ITMW_AXE: 'INSTANCE ItMw_2H_Axe (C_Item)\n{\n\tmainflag = ITEM_KAT_NF;\n\tflags = ITEM_2HD_AXE;\n\tvisual = "ItMw_2H_Axe_01.3DS";\n};',
    ITMW_NUMERIC: 'INSTANCE ItMw_Numeric (C_Item)\n{\n\tmainflag = ITEM_KAT_NF;\n\tflags = 65536;\n\tvisual = "ItMw_N.3DS";\n};',
    ITMW_MODFLAG: 'INSTANCE ItMw_Mod (C_Item)\n{\n\tflags = ITEM_MOD_FLAG;\n\tvisual = "ItMw_M.3DS";\n};',
    ITRW_BOW: 'INSTANCE ItRw_Bow_L_01 (C_Item)\n{\n\tmainflag = ITEM_KAT_FF;\n\tflags = ITEM_BOW;\n\tvisual = "ItRw_Bow_L_01.mms";\n};',
    ITRW_XBOW: 'INSTANCE ItRw_Crossbow_L_01 (C_Item)\n{\n\tmainflag = ITEM_KAT_FF;\n\tflags = ITEM_CROSSBOW;\n\tvisual = "ItRw_Crossbow_L_01.mms";\n};',
  };
  const itemSource = (name: string) => ITEMS[name.toUpperCase()];
  const FLAGS: Record<string, number> = {
    ITEM_2HD_SWD: 1 << 16, ITEM_2HD_AXE: 1 << 17, ITEM_BOW: 1 << 19, ITEM_CROSSBOW: 1 << 20,
  };
  const lookup = (name: string) => FLAGS[name.toUpperCase()];

  it('draws the armour mesh in place of the naked body, as the engine does', () => {
    expect(npcBodyRequest(VISUAL, itemSource)).toEqual({
      request: {
        model: 'HUMANS.MDS', body: 'Armor_Vlk_H.asc', bodyTexture: 1, skinColor: 0,
        head: 'Hum_Head_Bald', headTexture: 12, teethTexture: 0, scale: [0.9, 1, 1],
      },
      notes: [],
    });
  });

  it('draws the naked body when there is no armour', () => {
    expect(npcBodyRequest({ ...VISUAL, armor: null }, itemSource).request.body).toBe('hum_body_Naked0');
  });

  it('draws the naked body, and says why, for an armour it cannot find a visual_change for', () => {
    expect(npcBodyRequest({ ...VISUAL, armor: 'ITAR_Broken' }, itemSource)).toMatchObject({
      request: { body: 'hum_body_Naked0' },
      notes: ['Armour ITAR_Broken has no visual_change, so it is not drawn'],
    });
    expect(npcBodyRequest({ ...VISUAL, armor: 'ITAR_Mod' }, itemSource).notes)
      .toEqual(['Armour ITAR_Mod is not an item the project defines, so it is not drawn']);
  });


  const armed = (melee: string, ranged = '') =>
    npcBodyRequest({ ...VISUAL, armor: null }, itemSource, { melee, ranged }, lookup);

  it('asks for each equipped weapon by its item visual, on the slot its flags name (#536)', () => {
    expect(armed('ITMW_SWORD', 'ITRW_BOW').request.weapons).toEqual([
      { visual: 'ItMw_1h_Sword_01.3DS', slot: 'ZS_SWORD' },
      { visual: 'ItRw_Bow_L_01.mms', slot: 'ZS_BOW' },
    ]);
    expect(armed('ITMW_AXE', 'ITRW_XBOW').request.weapons).toEqual([
      { visual: 'ItMw_2H_Axe_01.3DS', slot: 'ZS_LONGSWORD' },
      { visual: 'ItRw_Crossbow_L_01.mms', slot: 'ZS_CROSSBOW' },
    ]);
    // A flag written as a number is still the engine's bit.
    expect(armed('ITMW_NUMERIC').request.weapons).toEqual([{ visual: 'ItMw_N.3DS', slot: 'ZS_LONGSWORD' }]);
    expect(armed('').request.weapons).toBeUndefined();
  });

  it('says why a weapon is not drawn, or where it was drawn on an assumption', () => {
    expect(armed('ITMW_BROKEN')).toMatchObject({
      notes: ['Weapon ITMW_BROKEN has no visual, so it is not drawn'],
    });
    expect(armed('ITMW_Mod').notes)
      .toEqual(['Weapon ITMW_Mod is not an item the project defines, so it is not drawn']);
    expect(armed('ITMW_MODFLAG')).toMatchObject({
      request: { weapons: [{ visual: 'ItMw_M.3DS', slot: 'ZS_SWORD' }] },
      notes: ['Weapon ITMW_MODFLAG has flags this cannot read, so it is drawn one-handed'],
    });
  });

  it('keeps the notes the visual already carries', () => {
    expect(npcBodyRequest({ ...VISUAL, armor: null, notes: ['Width assumed normal'] }, itemSource).notes)
      .toEqual(['Width assumed normal']);
  });
});

describe('withEdits', () => {
  const strength = (value: string): NpcStatement => ({
    kind: 'field', field: 'attribute', index: 'ATR_STRENGTH', value, text: '', range, valueRange: range,
  });
  const helper = call('B_SetNpcVisual', ['self', 'MALE', '"Hum_Head_Fatbald"', 'Face_N_Weak_Orry', 'BodyTex_N', 'NO_ARMOR']);
  const values = (npcDef: NpcDefinition) => npcDef.statements.map((s) =>
    (s.kind === 'field' ? `${s.field}[${s.index}]=${s.value}` : s.kind === 'call' ? `${s.name}(${s.args.join(',')})` : s.text));

  it('previews unsaved form edits where the writer would put them', () => {
    const before = npc(strength('50'), helper);
    const after = withEdits(before, [
      { op: 'set', field: 'attribute', index: 'atr_strength', value: '120' },
      { op: 'setCall', name: 'B_SetNpcVisual', args: ['self', 'MALE', '"Hum_Head_Bald"', '3', 'BodyTex_N', 'NO_ARMOR'] },
    ]);
    expect(values(after)).toEqual([
      'attribute[ATR_STRENGTH]=120',
      'B_SetNpcVisual(self,MALE,"Hum_Head_Bald",3,BodyTex_N,NO_ARMOR)',
    ]);
    // The definition it was given is untouched.
    expect(values(before)[0]).toBe('attribute[ATR_STRENGTH]=50');
  });

  it('adds where the writer does, and removes by occurrence', () => {
    const equip = (item: string) => call('EquipItem', ['self', item]);
    const after = withEdits(npc(helper, equip('ItMw_A'), equip('ItRw_B')), [
      { op: 'set', field: 'level', value: '3' },
      { op: 'removeCall', name: 'EquipItem', occurrence: 1 },
      { op: 'addCall', name: 'EquipItem', args: ['self', 'ItRw_C'] },
      { op: 'remove', field: 'guild' },
    ]);
    expect(values(after)).toEqual([
      'B_SetNpcVisual(self,MALE,"Hum_Head_Fatbald",Face_N_Weak_Orry,BodyTex_N,NO_ARMOR)',
      'EquipItem(self,ItMw_A)',
      'EquipItem(self,ItRw_C)',
      'level[undefined]=3',
    ]);
  });

  it('puts a new field after the last field, and a set on an absent call inserts it', () => {
    const after = withEdits(npc(strength('50'), call('Mdl_SetModelFatness', ['self', '1'])), [
      { op: 'set', field: 'level', value: '3' },
      { op: 'setCall', name: 'B_SetNpcVisual', args: ['self', 'MALE'] },
    ]);
    expect(values(after)).toEqual([
      'attribute[ATR_STRENGTH]=50', 'level[undefined]=3', 'Mdl_SetModelFatness(self,1)', 'B_SetNpcVisual(self,MALE)',
    ]);
  });
});
