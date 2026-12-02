"use client";

import { useState, useTransition } from "react";
import { createProduct } from "@/app/admin/actions";
import type { Category } from "@/types/db";

const MAX_PHOTOS = 10;
const MAX_PHOTO_SIZE = 1024 * 1024;
const MAX_TOTAL_SIZE = 10 * 1024 * 1024;

async function compressPhoto(file: File): Promise<File> {
  const bitmap = await createImageBitmap(file);

  const maxDimension = 1600;
  const scale = Math.min(
    1,
    maxDimension / Math.max(bitmap.width, bitmap.height)
  );

  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);

  const ctx = canvas.getContext("2d");
  if (!ctx) {
    bitmap.close();
    throw new Error("Impossible de traiter cette image.");
  }

  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();

  const qualities = [0.9, 0.85, 0.8, 0.75, 0.7, 0.65, 0.6, 0.55, 0.5, 0.45];

  for (const quality of qualities) {
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/webp", quality)
    );

    if (blob && blob.size <= MAX_PHOTO_SIZE) {
      return new File(
        [blob],
        `${file.name.replace(/\.[^.]+$/, "")}.webp`,
        { type: "image/webp" }
      );
    }
  }

  throw new Error(
    `La photo "${file.name}" est trop lourde, même après compression.`
  );
}

export function CreateProductForm({
  categories,
}: {
  categories: Category[];
}) {
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState("");
  const [photos, setPhotos] = useState<File[]>([]);

  async function handlePhotos(files: FileList | null) {
    if (!files) return;

    const selected = Array.from(files);

    if (photos.length + selected.length > MAX_PHOTOS) {
      setMessage("Tu peux sélectionner 10 photos maximum.");
      return;
    }

    try {
      setMessage("Compression des photos en cours...");

      const compressed = await Promise.all(
        selected.map(compressPhoto)
      );

      const updated = [...photos, ...compressed];
      const totalSize = updated.reduce((sum, file) => sum + file.size, 0);

      if (totalSize > MAX_TOTAL_SIZE) {
        setMessage("Le poids total des photos dépasse 10 Mo.");
        return;
      }

      setPhotos(updated);
      setMessage(`${updated.length} photo(s) prête(s).`);
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : "Erreur lors de la compression des photos."
      );
    }
  }

  function removePhoto(index: number) {
    setPhotos((current) => current.filter((_, i) => i !== index));
  }

  function handleSubmit(formData: FormData) {
    setMessage("");

    startTransition(async () => {
      photos.forEach((photo) => formData.append("images", photo));

      const result = await createProduct(formData);

      if (result?.ok) {
        setMessage("Produit créé avec succès.");
        setPhotos([]);
        window.location.reload();
      } else {
        setMessage(result?.error ?? "Une erreur est survenue.");
      }
    });
  }

  return (
    <form action={handleSubmit} className="mt-5 space-y-4 rounded-xl border p-4">
      <div>
        <label className="mb-1 block text-sm font-medium">Nom du produit</label>
        <input name="name" required className="w-full rounded-lg border p-3" />
      </div>

      <div>
        <label className="mb-1 block text-sm font-medium">Marque</label>
        <input name="brand" className="w-full rounded-lg border p-3" />
      </div>

      <div>
        <label className="mb-1 block text-sm font-medium">Prix</label>
        <input
          name="price"
          type="number"
          min="0"
          required
          className="w-full rounded-lg border p-3"
        />
      </div>

      <div>
        <label className="mb-1 block text-sm font-medium">Prix barré</label>
        <input
          name="compareAtPrice"
          type="number"
          min="0"
          className="w-full rounded-lg border p-3"
        />
      </div>

      <div>
        <label className="mb-1 block text-sm font-medium">Catégorie</label>
        <select
          name="categoryId"
          required
          className="w-full rounded-lg border p-3"
        >
          <option value="">Choisir une catégorie</option>
          {categories.map((category) => (
            <option key={category.id} value={category.id}>
              {category.name}
            </option>
          ))}
        </select>
      </div>

      <div>
        <label className="mb-1 block text-sm font-medium">Description</label>
        <textarea
          name="description"
          rows={4}
          className="w-full rounded-lg border p-3"
        />
      </div>

      <div>
        <label className="mb-2 block text-sm font-medium">
          Photos du produit (10 maximum)
        </label>

        <input
          type="file"
          accept="image/*"
          multiple
          onChange={(event) => {
            handlePhotos(event.target.files);
            event.target.value = "";
          }}
          className="w-full rounded-lg border p-3"
        />

        <p className="mt-1 text-xs text-gray-500">
          Chaque photo est compressée automatiquement à 1 Mo maximum.
        </p>

        {photos.length > 0 && (
          <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3">
            {photos.map((photo, index) => (
              <div key={`${photo.name}-${index}`} className="relative">
                <img
                  src={URL.createObjectURL(photo)}
                  alt={`Photo ${index + 1}`}
                  className="h-32 w-full rounded-lg object-cover"
                />
                <button
                  type="button"
                  onClick={() => removePhoto(index)}
                  className="absolute right-2 top-2 rounded-full bg-black px-2 py-1 text-xs text-white"
                >
                  Retirer
                </button>
                <p className="mt-1 text-xs text-gray-500">
                  {(photo.size / 1024).toFixed(0)} Ko
                </p>
              </div>
            ))}
          </div>
        )}
      </div>

      <button
        type="submit"
        disabled={pending}
        className="w-full rounded-lg bg-black p-3 font-medium text-white disabled:opacity-50"
      >
        {pending ? "Création en cours..." : "Créer le produit"}
      </button>

      {message && <p className="text-sm">{message}</p>}
    </form>
  );
}