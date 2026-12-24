import { CommonModule } from '@angular/common';
import { Component, computed, input, output } from '@angular/core';

import { HasFailedPipe } from '../../../../../shared/results/pipes/has-failed.pipe';
import { IsPendingPipe } from '../../../../../shared/results/pipes/is-pending.pipe';
import { Result } from '../../../../../shared/results/results';
import { Album } from '../../../../services/web-api/types/album';

export interface FolderSelectionEvent {
  album: Album;
  path: string;
}

@Component({
  standalone: true,
  selector: 'app-folder-tree-node',
  imports: [CommonModule, IsPendingPipe, HasFailedPipe],
  templateUrl: './folder-tree-node.component.html',
})
export class FolderTreeNodeComponent {
  readonly album = input.required<Album>();
  readonly depth = input<number>(0);
  readonly parentPath = input<string>('');
  readonly selectedAlbumId = input<string | undefined>();
  readonly expandedIds = input.required<string[]>();
  readonly childrenByParentId =
    input.required<Record<string, Result<Album[]>>>();

  readonly toggleExpand = output<string>();
  readonly selectFolder = output<FolderSelectionEvent>();
  readonly retryLoad = output<string>();

  readonly displayName = computed(() => this.album().albumName || 'All Photos');

  readonly currentPath = computed(() => {
    const parent = this.parentPath();
    const name = this.displayName();
    return parent ? `${parent} / ${name}` : name;
  });

  readonly isExpanded = computed(() =>
    this.expandedIds().includes(this.album().id),
  );

  readonly isSelected = computed(
    () => this.selectedAlbumId() === this.album().id,
  );

  readonly childrenResult = computed(
    () => this.childrenByParentId()[this.album().id],
  );

  onToggleExpandClick(event: MouseEvent): void {
    event.stopPropagation();
    this.toggleExpand.emit(this.album().id);
  }

  onSelectClick(): void {
    this.selectFolder.emit({
      album: this.album(),
      path: this.currentPath(),
    });
  }

  onRetryClick(): void {
    this.retryLoad.emit(this.album().id);
  }
}
