import { Fields } from '../lib/Fields';

describe('Fields', () => {
  describe('of', () => {
    it('should accept a mapping', () => {
      expect(Fields.of({ a: 'b' }, 'f.yml').string('a')).toBe('b');
    });

    it('should treat an empty document as an empty mapping', () => {
      expect(Fields.of(null, 'f.yml').optionalString('a')).toBeUndefined();
      expect(Fields.of(undefined, 'f.yml').optionalString('a')).toBeUndefined();
    });

    it('should reject other values', () => {
      expect(() => Fields.of('text', 'f.yml')).toThrow('f.yml: expected a mapping of fields');
      expect(() => Fields.of([ 'a' ], 'f.yml')).toThrow('f.yml: expected a mapping of fields');
    });
  });

  describe('strings', () => {
    const fields = Fields.of({ text: 'a', number: 2027, empty: '', list: [ 'a' ]}, 'f.yml');

    it('should read strings and numbers as strings', () => {
      expect(fields.optionalString('text')).toBe('a');
      expect(fields.optionalString('number')).toBe('2027');
      expect(fields.optionalString('missing')).toBeUndefined();
    });

    it('should reject other values', () => {
      expect(() => fields.optionalString('list')).toThrow('f.yml: list must be a string');
    });

    it('should require non-empty strings', () => {
      expect(fields.string('text')).toBe('a');
      expect(() => fields.string('empty')).toThrow('f.yml: empty is required');
      expect(() => fields.string('missing')).toThrow('f.yml: missing is required');
    });
  });

  describe('booleans', () => {
    const fields = Fields.of({ yes: true, no: false, text: 'yes' }, 'f.yml');

    it('should read booleans with defaults', () => {
      expect(fields.boolean('yes', false)).toBe(true);
      expect(fields.boolean('no', true)).toBe(false);
      expect(fields.boolean('missing', true)).toBe(true);
    });

    it('should reject other values', () => {
      expect(() => fields.boolean('text', true)).toThrow('f.yml: text must be true or false');
    });
  });

  describe('positive integers', () => {
    const fields = Fields.of({ one: 1, zero: 0, half: 0.5, text: '1' }, 'f.yml');

    it('should read positive integers with defaults', () => {
      expect(fields.positiveInteger('one', 20)).toBe(1);
      expect(fields.positiveInteger('missing', 20)).toBe(20);
    });

    it('should reject other values', () => {
      expect(() => fields.positiveInteger('zero', 20)).toThrow('f.yml: zero must be a positive integer');
      expect(() => fields.positiveInteger('half', 20)).toThrow('f.yml: half must be a positive integer');
      expect(() => fields.positiveInteger('text', 20)).toThrow('f.yml: text must be a positive integer');
    });
  });

  describe('dates', () => {
    const fields = Fields.of({
      string: '2027-01-01T12:00:00Z',
      date: new Date('2027-01-02T00:00:00Z'),
      invalid: 'tomorrow',
      number: 5,
    }, 'f.yml');

    it('should read ISO strings and dates', () => {
      expect(fields.optionalDate('string')).toEqual(new Date('2027-01-01T12:00:00Z'));
      expect(fields.date('date')).toEqual(new Date('2027-01-02T00:00:00Z'));
      expect(fields.optionalDate('missing')).toBeUndefined();
    });

    it('should reject other values', () => {
      expect(() => fields.optionalDate('invalid')).toThrow('f.yml: invalid must be a date');
      expect(() => fields.optionalDate('number')).toThrow('f.yml: number must be a date');
    });

    it('should require dates', () => {
      expect(() => fields.date('missing')).toThrow('f.yml: missing is required');
    });
  });

  describe('lists', () => {
    const fields = Fields.of({ strings: [ 'a', 'b' ], mixed: [ 'a', 1 ], text: 'a', mappings: [{ a: 'b' }]}, 'f.yml');

    it('should read lists of strings', () => {
      expect(fields.stringList('strings')).toEqual([ 'a', 'b' ]);
      expect(fields.stringList('missing')).toEqual([]);
    });

    it('should reject other values as lists of strings', () => {
      expect(() => fields.stringList('mixed')).toThrow('f.yml: mixed must be a list of strings');
    });

    it('should read lists of mappings', () => {
      const [ entry ] = fields.mappingList('mappings');
      expect(entry.string('a')).toBe('b');
      expect(() => entry.string('c')).toThrow('f.yml: mappings[0]: c is required');
      expect(fields.mappingList('missing')).toEqual([]);
    });

    it('should reject other values as lists of mappings', () => {
      expect(() => fields.mappingList('text')).toThrow('f.yml: text must be a list');
    });
  });

  describe('done', () => {
    it('should accept reading all fields', () => {
      const fields = Fields.of({ a: 'b' }, 'f.yml');
      fields.optionalString('a');
      expect(() => fields.done()).not.toThrow();
    });

    it('should reject fields that were not read', () => {
      expect(() => Fields.of({ a: 'b' }, 'f.yml').done()).toThrow('f.yml: unknown field a');
      expect(() => Fields.of({ a: 'b', c: 'd' }, 'f.yml').done()).toThrow('f.yml: unknown fields a, c');
    });
  });
});
