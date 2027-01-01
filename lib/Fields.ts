/**
 * Reads typed fields from a parsed YAML object, with errors that name the file and field.
 */
export class Fields {
  private readonly unread: Set<string>;

  public constructor(
    private readonly data: Record<string, unknown>,
    private readonly source: string,
  ) {
    this.unread = new Set(Object.keys(data));
  }

  /**
   * Wrap a parsed YAML value that must be a mapping.
   * @param data A parsed YAML value.
   * @param source The file it came from, for errors.
   */
  public static of(data: unknown, source: string): Fields {
    if (data === null || data === undefined) {
      return new Fields({}, source);
    }
    if (typeof data !== 'object' || Array.isArray(data)) {
      throw new TypeError(`${source}: expected a mapping of fields`);
    }
    return new Fields(<Record<string, unknown>> data, source);
  }

  public error(field: string, message: string): Error {
    return new Error(`${this.source}: ${field} ${message}`);
  }

  private take(field: string): unknown {
    this.unread.delete(field);
    return this.data[field];
  }

  public optionalString(field: string): string | undefined {
    const value = this.take(field);
    if (value === undefined || value === null) {
      return undefined;
    }
    if (typeof value === 'number') {
      return String(value);
    }
    if (typeof value !== 'string') {
      throw this.error(field, 'must be a string');
    }
    return value;
  }

  public string(field: string): string {
    const value = this.optionalString(field);
    if (value === undefined || value === '') {
      throw this.error(field, 'is required');
    }
    return value;
  }

  public boolean(field: string, defaultValue: boolean): boolean {
    const value = this.take(field);
    if (value === undefined || value === null) {
      return defaultValue;
    }
    if (typeof value !== 'boolean') {
      throw this.error(field, 'must be true or false');
    }
    return value;
  }

  public positiveInteger(field: string, defaultValue: number): number {
    const value = this.take(field);
    if (value === undefined || value === null) {
      return defaultValue;
    }
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
      throw this.error(field, 'must be a positive integer');
    }
    return value;
  }

  /**
   * A date, given as a YAML timestamp or an ISO 8601 string.
   * @param field The field name.
   */
  public optionalDate(field: string): Date | undefined {
    const value = this.take(field);
    if (value === undefined || value === null) {
      return undefined;
    }
    const date = value instanceof Date ? value : new Date(typeof value === 'string' ? value : Number.NaN);
    if (Number.isNaN(date.getTime())) {
      throw this.error(field, 'must be a date, such as 2027-01-01T12:00:00Z');
    }
    return date;
  }

  public date(field: string): Date {
    const value = this.optionalDate(field);
    if (!value) {
      throw this.error(field, 'is required, such as 2027-01-01T12:00:00Z');
    }
    return value;
  }

  public stringList(field: string): string[] {
    const value = this.take(field);
    if (value === undefined || value === null) {
      return [];
    }
    if (!Array.isArray(value) || value.some(entry => typeof entry !== 'string')) {
      throw this.error(field, 'must be a list of strings');
    }
    return <string[]> value;
  }

  public mappingList(field: string): Fields[] {
    const value = this.take(field);
    if (value === undefined || value === null) {
      return [];
    }
    if (!Array.isArray(value)) {
      throw this.error(field, 'must be a list');
    }
    return value.map((entry, index) => Fields.of(entry, `${this.source}: ${field}[${index}]`));
  }

  /**
   * Fail on fields that were never read, which are most likely typos.
   */
  public done(): void {
    if (this.unread.size > 0) {
      throw new Error(`${this.source}: unknown field${this.unread.size > 1 ? 's' : ''} ${[ ...this.unread ].join(', ')}`);
    }
  }
}
