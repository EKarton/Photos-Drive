import { createFeature, createReducer, on } from '@ngrx/store';

import { toSuccess } from '../../../shared/results/results';
import * as albumsActions from './albums.actions';
import { AlbumsState, buildInitialState, FEATURE_KEY } from './albums.state';

/** The albums reducer */
export const albumsReducer = createReducer(
  buildInitialState(),

  on(
    albumsActions.loadAlbumDetailsResult,
    (state, { albumId, result }): AlbumsState => {
      return {
        ...state,
        idToDetails: state.idToDetails.set(albumId, result),
      };
    },
  ),

  on(albumsActions.addAlbum, (state, { album }): AlbumsState => {
    return {
      ...state,
      idToDetails: state.idToDetails.set(album.id, toSuccess(album)),
    };
  }),
);

export const albumsFeature = createFeature({
  name: FEATURE_KEY,
  reducer: albumsReducer,
});
