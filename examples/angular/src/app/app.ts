import { Component, CUSTOM_ELEMENTS_SCHEMA, signal } from '@angular/core';
import { defineSociogramElement } from 'sociogram/element';
import type { SociogramErrorDetail } from 'sociogram/element';
import { communityGraph } from './graph';
import { loadFile } from './load-file';

// Register <sociogram-view> once, in the browser. (With server-side rendering,
// call this only when `isPlatformBrowser(platformId)` is true.)
defineSociogramElement();

@Component({
  selector: 'app-root',
  // Lets Angular accept <sociogram-view> and bind its properties and events.
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  styleUrl: './app.css',
  templateUrl: './app.html',
})
export class App {
  protected readonly graph = signal(communityGraph());
  protected readonly loaded = signal('none');
  protected readonly shown = signal(true);
  protected readonly inSpace = signal(false);
  protected readonly space = { depthFade: 0.5 };
  protected readonly status = signal('loading');
  protected readonly clicks = signal(0);
  protected readonly hover = signal<number | null>(null);

  protected toggle(): void {
    this.status.set('loading'); // a new mount starts from scratch
    this.shown.update((shown) => !shown);
  }

  // Links with a "source" and a "target" replace the graph.
  protected async open(event: Event): Promise<void> {
    const file = (event.target as HTMLInputElement).files?.[0];
    if (!file) return;
    try {
      const { data } = await loadFile(file);
      this.graph.set(data);
      this.loaded.set(`${data.nodeCount} nodes`);
    } catch (error) {
      this.loaded.set(String(error));
    }
  }

  protected onHover(event: Event): void {
    this.hover.set((event as CustomEvent<number | null>).detail);
  }

  protected onError(event: Event): void {
    const { error, phase } = (event as CustomEvent<SociogramErrorDetail>).detail;
    this.status.set(`error (${phase}): ${error.message}`);
  }
}
