import { CommonModule } from '@angular/common';
import {
  Component,
  effect,
  inject,
  input,
  OnInit,
  output,
  signal,
} from '@angular/core';

import { HasFailedPipe } from '../../../../shared/results/pipes/has-failed.pipe';
import { IsPendingPipe } from '../../../../shared/results/pipes/is-pending.pipe';
import { FolderFilter } from '../photos-filter.model';
import { FolderTreeStore } from './folder-tree.store';
import {
  FolderSelectionEvent,
  FolderTreeNodeComponent,
} from './folder-tree-node/folder-tree-node.component';

@Component({
  standalone: true,
  selector: 'app-folder-filter-panel',
  imports: [
    CommonModule,
    IsPendingPipe,
    HasFailedPipe,
    FolderTreeNodeComponent,
  ],
  templateUrl: './folder-filter-panel.component.html',
})
export class FolderFilterPanelComponent implements OnInit {
  readonly selectedFilter = input<FolderFilter | undefined>();
  readonly applyFilter = output<FolderFilter>();
  readonly clearFilter = output<void>();

  private readonly folderTreeStore = inject(FolderTreeStore);

  readonly rootAlbum = this.folderTreeStore.rootAlbum;
  readonly childrenByParentId = this.folderTreeStore.childrenByParentId;
  readonly expandedIds = this.folderTreeStore.expandedIds;

  readonly draftSelection = signal<FolderFilter | undefined>(undefined);

  constructor() {
    effect(() => {
      this.draftSelection.set(this.selectedFilter());
    });
  }

  ngOnInit(): void {
    this.folderTreeStore.loadRootAlbum();
  }

  toggleExpand(albumId: string): void {
    this.folderTreeStore.toggleExpand(albumId);
  }

  retryLoad(albumId: string): void {
    this.folderTreeStore.loadChildren(albumId);
  }

  retryRoot(): void {
    this.folderTreeStore.loadRootAlbum();
  }

  selectFolder(event: FolderSelectionEvent): void {
    this.draftSelection.set({
      albumId: event.album.id,
      albumName: event.album.albumName || 'All Photos',
      path: event.path,
    });
  }

  clear(): void {
    this.draftSelection.set(undefined);
    this.clearFilter.emit();
  }

  apply(): void {
    this.applyFilter.emit(this.draftSelection()!);
  }
}
