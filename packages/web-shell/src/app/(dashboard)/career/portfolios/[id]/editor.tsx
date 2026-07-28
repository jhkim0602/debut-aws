"use client";

import { useState, useCallback } from "react";
import { apiClient } from "@/lib/api-client";
import { useApiMutation } from "@/hooks/use-api-mutation";
import { Modal } from "@/components/ui/modal";

interface PortfolioItem {
  id: string;
  title: string;
  description: string;
  imageUrl: string;
  tags: string[];
  link: string;
  order: number;
}

interface PortfolioEditorProps {
  portfolioId: string;
}

function generateId(): string {
  return `item-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function PortfolioEditor({ portfolioId }: PortfolioEditorProps) {
  const [items, setItems] = useState<PortfolioItem[]>([]);
  const [editingItem, setEditingItem] = useState<PortfolioItem | null>(null);
  const [editModalOpen, setEditModalOpen] = useState(false);
  const [removeTarget, setRemoveTarget] = useState<string | null>(null);
  const [hasChanges, setHasChanges] = useState(false);

  const saveMutation = useApiMutation<void, PortfolioItem[]>(
    useCallback(
      (updatedItems: PortfolioItem[]) =>
        apiClient<void>(`/portfolios/${portfolioId}/items`, {
          method: "PUT",
          body: JSON.stringify({ items: updatedItems }),
        }),
      [portfolioId]
    )
  );

  function handleAddItem() {
    const newItem: PortfolioItem = {
      id: generateId(),
      title: "",
      description: "",
      imageUrl: "",
      tags: [],
      link: "",
      order: items.length,
    };
    setEditingItem(newItem);
    setEditModalOpen(true);
  }

  function handleEditItem(item: PortfolioItem) {
    setEditingItem({ ...item });
    setEditModalOpen(true);
  }

  function handleSaveItem() {
    if (!editingItem) return;
    if (!editingItem.title.trim()) return;

    const exists = items.find((i) => i.id === editingItem.id);
    if (exists) {
      setItems((prev) =>
        prev.map((i) => (i.id === editingItem.id ? editingItem : i))
      );
    } else {
      setItems((prev) => [...prev, editingItem]);
    }
    setEditModalOpen(false);
    setEditingItem(null);
    setHasChanges(true);
  }

  function handleRemoveItem(id: string) {
    setItems((prev) => prev.filter((i) => i.id !== id));
    setRemoveTarget(null);
    setHasChanges(true);
  }

  function handleMoveUp(index: number) {
    if (index === 0) return;
    setItems((prev) => {
      const next = [...prev];
      [next[index - 1], next[index]] = [next[index], next[index - 1]];
      return next.map((item, i) => ({ ...item, order: i }));
    });
    setHasChanges(true);
  }

  function handleMoveDown(index: number) {
    if (index === items.length - 1) return;
    setItems((prev) => {
      const next = [...prev];
      [next[index], next[index + 1]] = [next[index + 1], next[index]];
      return next.map((item, i) => ({ ...item, order: i }));
    });
    setHasChanges(true);
  }

  async function handleSaveAll() {
    await saveMutation.mutate(items);
    setHasChanges(false);
  }

  return (
    <div>
      <div className="mb-4 flex items-center justify-between">
        <h3 className="text-lg font-medium text-gray-900">Portfolio Items</h3>
        <div className="flex gap-2">
          <button
            onClick={handleAddItem}
            className="rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700"
          >
            Add Item
          </button>
          {hasChanges && (
            <button
              onClick={handleSaveAll}
              disabled={saveMutation.loading}
              className="rounded-lg bg-green-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-green-700 disabled:opacity-50"
            >
              {saveMutation.loading ? "Saving..." : "Save Changes"}
            </button>
          )}
        </div>
      </div>

      {saveMutation.error && (
        <div className="mb-4 rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700">
          {saveMutation.error}
        </div>
      )}

      {items.length === 0 ? (
        <div className="rounded-lg border-2 border-dashed border-gray-200 p-12 text-center">
          <svg
            className="mx-auto h-10 w-10 text-gray-300"
            fill="none"
            viewBox="0 0 24 24"
            strokeWidth={1.5}
            stroke="currentColor"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M12 4.5v15m7.5-7.5h-15"
            />
          </svg>
          <p className="mt-2 text-sm text-gray-500">
            No items yet. Add your first project or work.
          </p>
          <button
            onClick={handleAddItem}
            className="mt-4 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
          >
            Add First Item
          </button>
        </div>
      ) : (
        <div className="space-y-3">
          {items.map((item, index) => (
            <div
              key={item.id}
              className="flex items-center gap-3 rounded-lg border border-gray-200 p-4"
            >
              {/* Reorder Controls */}
              <div className="flex flex-col gap-1">
                <button
                  onClick={() => handleMoveUp(index)}
                  disabled={index === 0}
                  className="rounded p-0.5 text-gray-400 hover:bg-gray-100 hover:text-gray-600 disabled:opacity-30"
                  aria-label="Move up"
                >
                  <svg
                    className="h-4 w-4"
                    fill="none"
                    viewBox="0 0 24 24"
                    strokeWidth={2}
                    stroke="currentColor"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      d="m4.5 15.75 7.5-7.5 7.5 7.5"
                    />
                  </svg>
                </button>
                <button
                  onClick={() => handleMoveDown(index)}
                  disabled={index === items.length - 1}
                  className="rounded p-0.5 text-gray-400 hover:bg-gray-100 hover:text-gray-600 disabled:opacity-30"
                  aria-label="Move down"
                >
                  <svg
                    className="h-4 w-4"
                    fill="none"
                    viewBox="0 0 24 24"
                    strokeWidth={2}
                    stroke="currentColor"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      d="m19.5 8.25-7.5 7.5-7.5-7.5"
                    />
                  </svg>
                </button>
              </div>

              {/* Item Preview */}
              <div className="flex-1 min-w-0">
                <h4 className="font-medium text-gray-900 truncate">
                  {item.title}
                </h4>
                {item.description && (
                  <p className="mt-0.5 text-sm text-gray-500 truncate">
                    {item.description}
                  </p>
                )}
                {item.tags.length > 0 && (
                  <div className="mt-1 flex flex-wrap gap-1">
                    {item.tags.map((tag) => (
                      <span
                        key={tag}
                        className="rounded bg-gray-100 px-1.5 py-0.5 text-xs text-gray-600"
                      >
                        {tag}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {/* Actions */}
              <div className="flex gap-1">
                <button
                  onClick={() => handleEditItem(item)}
                  className="rounded p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-600"
                  aria-label="Edit item"
                >
                  <svg
                    className="h-4 w-4"
                    fill="none"
                    viewBox="0 0 24 24"
                    strokeWidth={1.5}
                    stroke="currentColor"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      d="m16.862 4.487 1.687-1.688a1.875 1.875 0 1 1 2.652 2.652L10.582 16.07a4.5 4.5 0 0 1-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 0 1 1.13-1.897l8.932-8.931Zm0 0L19.5 7.125M18 14v4.75A2.25 2.25 0 0 1 15.75 21H5.25A2.25 2.25 0 0 1 3 18.75V8.25A2.25 2.25 0 0 1 5.25 6H10"
                    />
                  </svg>
                </button>
                <button
                  onClick={() => setRemoveTarget(item.id)}
                  className="rounded p-1.5 text-gray-400 hover:bg-red-50 hover:text-red-600"
                  aria-label="Remove item"
                >
                  <svg
                    className="h-4 w-4"
                    fill="none"
                    viewBox="0 0 24 24"
                    strokeWidth={1.5}
                    stroke="currentColor"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      d="m14.74 9-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 0 1-2.244 2.077H8.084a2.25 2.25 0 0 1-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 0 0-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 0 1 3.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 0 0-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 0 0-7.5 0"
                    />
                  </svg>
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Edit/Add Item Modal */}
      <Modal
        open={editModalOpen}
        onClose={() => {
          setEditModalOpen(false);
          setEditingItem(null);
        }}
        title={editingItem?.title ? "Edit Item" : "Add New Item"}
      >
        {editingItem && (
          <ItemForm
            item={editingItem}
            onChange={setEditingItem}
            onSave={handleSaveItem}
            onCancel={() => {
              setEditModalOpen(false);
              setEditingItem(null);
            }}
          />
        )}
      </Modal>

      {/* Remove Confirmation Modal */}
      <Modal
        open={removeTarget !== null}
        onClose={() => setRemoveTarget(null)}
        title="Remove Item"
      >
        <div>
          <p className="text-sm text-gray-600">
            Are you sure you want to remove this item? This cannot be undone.
          </p>
          <div className="mt-6 flex justify-end gap-3">
            <button
              onClick={() => setRemoveTarget(null)}
              className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
            >
              Cancel
            </button>
            <button
              onClick={() => removeTarget && handleRemoveItem(removeTarget)}
              className="rounded-lg bg-red-600 px-4 py-2 text-sm font-medium text-white hover:bg-red-700"
            >
              Remove
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}

// ---- Item Form Sub-component ----

interface ItemFormProps {
  item: PortfolioItem;
  onChange: (item: PortfolioItem) => void;
  onSave: () => void;
  onCancel: () => void;
}

function ItemForm({ item, onChange, onSave, onCancel }: ItemFormProps) {
  const [tagInput, setTagInput] = useState("");

  function handleAddTag() {
    const tag = tagInput.trim();
    if (tag && !item.tags.includes(tag)) {
      onChange({ ...item, tags: [...item.tags, tag] });
    }
    setTagInput("");
  }

  function handleTagKeyDown(e: React.KeyboardEvent) {
    if (e.key === "Enter") {
      e.preventDefault();
      handleAddTag();
    }
  }

  function handleRemoveTag(tag: string) {
    onChange({ ...item, tags: item.tags.filter((t) => t !== tag) });
  }

  return (
    <div className="space-y-4">
      {/* Title */}
      <div>
        <label htmlFor="item-title" className="block text-sm font-medium text-gray-700">
          Title <span className="text-red-500">*</span>
        </label>
        <input
          id="item-title"
          type="text"
          value={item.title}
          onChange={(e) => onChange({ ...item, title: e.target.value })}
          className="mt-1 block w-full rounded-lg border border-gray-300 px-3 py-2 text-gray-900 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
          placeholder="Project title"
        />
      </div>

      {/* Description */}
      <div>
        <label htmlFor="item-desc" className="block text-sm font-medium text-gray-700">
          Description
        </label>
        <textarea
          id="item-desc"
          value={item.description}
          onChange={(e) => onChange({ ...item, description: e.target.value })}
          rows={3}
          className="mt-1 block w-full rounded-lg border border-gray-300 px-3 py-2 text-gray-900 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
          placeholder="Brief description of the project..."
        />
      </div>

      {/* Image URL */}
      <div>
        <label htmlFor="item-image" className="block text-sm font-medium text-gray-700">
          Image URL
        </label>
        <input
          id="item-image"
          type="url"
          value={item.imageUrl}
          onChange={(e) => onChange({ ...item, imageUrl: e.target.value })}
          className="mt-1 block w-full rounded-lg border border-gray-300 px-3 py-2 text-gray-900 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
          placeholder="https://example.com/image.png"
        />
      </div>

      {/* Link */}
      <div>
        <label htmlFor="item-link" className="block text-sm font-medium text-gray-700">
          Link
        </label>
        <input
          id="item-link"
          type="url"
          value={item.link}
          onChange={(e) => onChange({ ...item, link: e.target.value })}
          className="mt-1 block w-full rounded-lg border border-gray-300 px-3 py-2 text-gray-900 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
          placeholder="https://example.com/project"
        />
      </div>

      {/* Tags */}
      <div>
        <label htmlFor="item-tags" className="block text-sm font-medium text-gray-700">
          Tags
        </label>
        <div className="mt-1 flex gap-2">
          <input
            id="item-tags"
            type="text"
            value={tagInput}
            onChange={(e) => setTagInput(e.target.value)}
            onKeyDown={handleTagKeyDown}
            className="block w-full rounded-lg border border-gray-300 px-3 py-2 text-gray-900 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
            placeholder="Add a tag and press Enter"
          />
          <button
            type="button"
            onClick={handleAddTag}
            className="rounded-lg bg-gray-100 px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-200"
          >
            Add
          </button>
        </div>
        {item.tags.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1">
            {item.tags.map((tag) => (
              <span
                key={tag}
                className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-2 py-0.5 text-xs text-blue-700"
              >
                {tag}
                <button
                  type="button"
                  onClick={() => handleRemoveTag(tag)}
                  className="text-blue-400 hover:text-blue-600"
                  aria-label={`Remove tag ${tag}`}
                >
                  &times;
                </button>
              </span>
            ))}
          </div>
        )}
      </div>

      {/* Actions */}
      <div className="flex justify-end gap-3 border-t border-gray-100 pt-4">
        <button
          type="button"
          onClick={onCancel}
          className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={onSave}
          disabled={!item.title.trim()}
          className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
        >
          Save Item
        </button>
      </div>
    </div>
  );
}
