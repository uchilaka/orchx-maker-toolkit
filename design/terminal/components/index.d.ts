import * as React from 'react';

export type Tone = 'muted' | 'good' | 'warn' | 'bad' | 'link';
export interface MeterValue {
  /** Percentage used, 0 to 100 */
  used: number;
  /** Percentage of the time gone. Leave out for a meter with no tick */
  elapsed?: number;
  tone?: Tone;
  /** Default 10 */
  cells?: number;
}
/** A string, a toned string, a meter, or a list of those drawn as one fact */
export type Span = string | { text: string; tone?: Tone } | { meter: MeterValue } | Span[];

// StatusLine
export interface StatusLineProps {
  segments?: Span[];
  /** Terminal width. The row is cut at columns - 4, as Claude Code does */
  columns?: number;
  style?: React.CSSProperties;
}
export declare function StatusLine(props: StatusLineProps): JSX.Element;

// Meter
export interface MeterProps extends MeterValue {
  /** What a screen reader says. Default: "19% used, 63% of the time gone" */
  label?: string;
  style?: React.CSSProperties;
}
export declare function Meter(props: MeterProps): JSX.Element;

// CommandSample
export type SampleLine = string | { text?: string; spans?: Span[]; tone?: Tone; /** true draws $ */ prompt?: boolean | string };
export interface CommandSampleProps {
  title?: React.ReactNode;
  lines?: SampleLine[];
  status?: Span[];
  /** Default 80 */
  columns?: number;
  /** Follows the page unless set */
  theme?: 'light' | 'dark';
  style?: React.CSSProperties;
}
export declare function CommandSample(props: CommandSampleProps): JSX.Element;
