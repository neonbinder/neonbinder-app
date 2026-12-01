import { useCallback, useRef, useState, type DragEvent } from "react";

/**
 * Drag-and-drop tracking for a file drop zone: the one place the enter/leave
 * depth counter and the "stop the browser opening the file" rule live (NEO-707,
 * lifted out of `Dropzone`, behaviour unchanged).
 *
 * Spread `dropProps` on the zone's element. `dragging` is true while a drag is
 * over it, and stays steady while the pointer crosses the zone's children:
 * drag events fire for every child element, so a boolean flips off the moment
 * the pointer enters an inner node, and counting enter/leave is what holds the
 * highlight.
 *
 * Every drag over the zone is cancelled (`preventDefault`), so a drop anywhere
 * on it never makes the browser navigate to the file.
 *
 * `disabled` takes no files and shows no highlight; a drop that carried files
 * is reported to `onFilesWhileDisabled` so the caller can say so.
 */
export function useFileDrop({
  onFiles,
  disabled = false,
  onFilesWhileDisabled,
}: {
  onFiles: (files: File[]) => void;
  disabled?: boolean;
  onFilesWhileDisabled?: () => void;
}) {
  const [dragging, setDragging] = useState(false);
  const depth = useRef(0);

  const onDragEnter = useCallback(
    (e: DragEvent) => {
      e.preventDefault();
      depth.current += 1;
      if (!disabled) setDragging(true);
    },
    [disabled],
  );
  const onDragOver = useCallback((e: DragEvent) => e.preventDefault(), []);
  const onDragLeave = useCallback(() => {
    depth.current -= 1;
    if (depth.current <= 0) setDragging(false);
  }, []);
  const onDrop = useCallback(
    (e: DragEvent) => {
      e.preventDefault();
      depth.current = 0;
      setDragging(false);
      const list = e.dataTransfer.files;
      if (!disabled) {
        if (list && list.length > 0) onFiles(Array.from(list));
      } else if (list.length > 0) onFilesWhileDisabled?.();
    },
    [disabled, onFiles, onFilesWhileDisabled],
  );

  return { dragging, dropProps: { onDragEnter, onDragOver, onDragLeave, onDrop } };
}
