import { useEffect, useMemo, useState } from 'react';
import { Modal, ListGroup, Form } from 'react-bootstrap';
import { fuzzyScore } from '../util/fuzzyMatch';

// VSCode-style "Go to File" palette; ModelFileEditor owns the Ctrl/Cmd+P shortcut.
const QuickOpenPalette = ({ files, onSelect, onClose }) => {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);

  const matches = useMemo(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      return files;
    }
    return files
      .map((file) => ({ file, score: fuzzyScore(trimmed, file.name) }))
      .filter((m) => m.score !== null)
      .sort((a, b) => b.score - a.score)
      .map((m) => m.file);
  }, [files, query]);

  useEffect(() => {
    document
      .getElementById(`quick-open-item-${activeIndex}`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex]);

  const handleKeyDown = (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((i) => Math.min(i + 1, matches.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((i) => Math.max(i - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (matches[activeIndex]) {
        onSelect(matches[activeIndex].name);
      }
    }
  };

  return (
    <Modal
      show
      onHide={onClose}
      animation={false}
      dialogClassName="quick-open-dialog"
      contentClassName="quick-open-content"
    >
      <Form.Control
        autoFocus
        className="quick-open-input"
        placeholder="Go to file…"
        aria-label="Go to file"
        role="combobox"
        aria-expanded
        aria-controls="quick-open-list"
        aria-activedescendant={
          matches.length > 0 ? `quick-open-item-${activeIndex}` : undefined
        }
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          // The best match comes first.
          setActiveIndex(0);
        }}
        onKeyDown={handleKeyDown}
      />
      <ListGroup
        id="quick-open-list"
        className="quick-open-list"
        variant="flush"
        role="listbox"
      >
        {matches.map((file, i) => (
          <ListGroup.Item
            key={file.name}
            id={`quick-open-item-${i}`}
            role="option"
            aria-selected={i === activeIndex}
            action
            active={i === activeIndex}
            onMouseEnter={() => setActiveIndex(i)}
            onClick={() => onSelect(file.name)}
          >
            {file.name}
          </ListGroup.Item>
        ))}
        {matches.length === 0 && (
          <ListGroup.Item disabled>No matching files</ListGroup.Item>
        )}
      </ListGroup>
    </Modal>
  );
};

export default QuickOpenPalette;
