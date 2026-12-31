import React from 'react';
import { openFile } from '../services/api.js';

/** Opens an uploaded file. The files are private, so they are fetched with the user's sign-in. */
export function FileLink({ url, name, children, ...props }) {
  return (
    <button
      type="button"
      {...props}
      onClick={() => openFile(url, name).catch((error) => {
        console.error('Failed to open file:', error);
        window.alert(error.response?.status === 404
          ? 'This file is not in the file storage any more.'
          : 'Unable to open this file. Please try again.');
      })}
    >
      {children}
    </button>
  );
}
