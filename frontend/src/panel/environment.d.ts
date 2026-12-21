declare const AgyHost: typeof import('./host').default;
declare var katex: { render(source: string, element: HTMLElement, options: object): void };
declare const marked: { Marked: new (options: object) => { parse(text: string): string } };
declare const KuroMimiBundles: Record<string, [string, string][]>;
