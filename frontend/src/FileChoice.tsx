import { createEffect } from 'solid-js';
import { controlIcon, fillFiles, type FileOption } from './controls';

export function FileChoice(props: {
  title: string;
  files: FileOption[];
  value?: string;
  onPick: (path: string) => void;
}) {
  let select!: HTMLSelectElement;
  createEffect(() => fillFiles(select, props.title, props.files, props.value));
  return <label class="km-file-choice">
    {controlIcon('file')}
    <select ref={select} class="picker" aria-label={props.title}
      onChange={e => props.onPick(e.currentTarget.value)} />
  </label>;
}
