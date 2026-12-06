<script lang="ts">
  import { autocompletion, type CompletionContext } from '@codemirror/autocomplete';
  import { javascript } from '@codemirror/lang-javascript';
  import { EditorState } from '@codemirror/state';
  import { EditorView, keymap } from '@codemirror/view';
  import { basicSetup } from 'codemirror';
  import { onDestroy } from 'svelte';

  let {
    value,
    voices,
    onrun,
    onstop,
  }: { value: string; voices: string[]; onrun: (code: string) => void; onstop: () => void } = $props();

  let host: HTMLDivElement | undefined = $state();
  let view: EditorView | undefined;

  /** Voice names inside s("…") / sound("…") strings. */
  function voiceCompletions(ctx: CompletionContext) {
    const before = ctx.state.doc.sliceString(Math.max(0, ctx.pos - 200), ctx.pos);
    const m = /\b(?:s|sound)\(\s*["'][^"']*?([\w-]*)$/.exec(before);
    if (!m) return null;
    return {
      from: ctx.pos - (m[1]?.length ?? 0),
      options: voices.map((v) => ({ label: v, type: 'variable', detail: 'Voice' })),
    };
  }

  $effect(() => {
    if (!host || view) return;
    view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: value,
        extensions: [
          keymap.of([
            { key: 'Mod-Enter', run: (v) => (onrun(v.state.doc.toString()), true) },
            { key: 'Mod-.', run: () => (onstop(), true) },
          ]),
          basicSetup,
          javascript({ typescript: true }),
          autocompletion({ override: [voiceCompletions] }),
          EditorView.theme(
            {
              '&': { backgroundColor: '#111118', color: '#e8e8f0', fontSize: '13px' },
              '.cm-gutters': { backgroundColor: '#16161d', color: '#6a6a80', border: 'none' },
              '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: '#1f1f29' },
              '&.cm-focused .cm-cursor': { borderLeftColor: '#ff9f43' },
            },
            { dark: true },
          ),
        ],
      }),
    });
  });

  // External changes (grid edits) replace the document.
  $effect(() => {
    const next = value;
    if (view && view.state.doc.toString() !== next) {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: next } });
    }
  });

  onDestroy(() => view?.destroy());

  export function current(): string {
    return view?.state.doc.toString() ?? value;
  }
</script>

<div class="code" bind:this={host} data-testid="code-editor"></div>

<style>
  .code { border: 1px solid var(--line); border-radius: 6px; overflow: hidden; }
  .code :global(.cm-editor) { min-height: 220px; max-height: 60vh; }
</style>
