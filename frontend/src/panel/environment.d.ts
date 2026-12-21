declare const AgyHost: typeof import('./host').default;
declare var katex: { render(source: string, element: HTMLElement, options: object): void };
declare const marked: { lexer(text: string, options?: object): any[] };
declare const KuroMimiBundles: Record<string, [string, string][]>;
