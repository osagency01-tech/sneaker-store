"use client";

import { useState, useTransition } from "react";
import { createProduct } from "@/app/admin/actions";
import type { Category } from "@/types/db";

export function CreateProductForm({ categories }: { categories: Category[] }) {
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);

  async function compressPhoto(file: File): Promise<File> {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 1400 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Impossible de préparer une photo.");
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const toBlob = (quality: number) => new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error("Compression de photo impossible.")), "image/webp", quality);
    });
    let blob = await toBlob(0.78);
    if (blob.size > 300 * 1024) blob = await toBlob(0.62);
    if (blob.size > 300 * 1024) blob = await toBlob(0.48);
    return new File([blob], `${file.name.replace(/\.[^.]+$/, "")}.webp`, { type: "image/webp" });
  }

  async function submit(form: HTMLFormElement) {
    setMessage(null);
    try {
      const optimizedFiles = await Promise.all(selectedFiles.map(compressPhoto));
      const totalSize = optimizedFiles.reduce((sum, file) => sum + file.size, 0);
      if (totalSize > 850 * 1024) {
        setMessage({ ok: false, text: "Les photos restent trop lourdes. Réduis le nombre de photos sélectionnées." });
        return;
      }
      const data = new FormData(form);
      data.delete("images");
      for (const file of optimizedFiles) data.append("images", file, file.name);
      start(async () => {
        const result = await createProduct(data);
      setMessage(result.ok
        ? { ok: true, text: "Produit créé. Il apparaît dans la boutique s'il est publié." }
        : { ok: false, text: result.error ?? "Une erreur est survenue." });
        if (result.ok) {
          form.reset();
          setSelectedFiles([]);
          setOpen(false);
        }
      });
    } catch (error) {
      setMessage({ ok: false, text: error instanceof Error ? error.message : "Impossible de lire une des photos. Essaie en JPG ou PNG." });
    }
  }

  const field = "w-full rounded-xl border border-paper-line bg-paper px-3 py-2.5 text-sm";

  return (
    <section className="mt-5 rounded-card border border-paper-line bg-paper p-4">
      <button type="button" onClick={() => setOpen((v) => !v)} className="flex w-full items-center justify-between text-left">
        <span className="font-semibold">+ Ajouter un produit</span>
        <span className="text-xs text-ink-faint">{open ? "Fermer ▲" : "Nouveau produit ▼"}</span>
      </button>

      {open && (
        <form className="mt-4 space-y-3" onSubmit={(e) => { e.preventDefault(); void submit(e.currentTarget); }}>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="block text-xs text-ink-faint">Nom du produit *
              <input name="name" required minLength={2} maxLength={120} className={`${field} mt-1`} placeholder="Nike Air Max 90" />
            </label>
            <label className="block text-xs text-ink-faint">Marque
              <input name="brand" maxLength={80} className={`${field} mt-1`} placeholder="Nike" />
            </label>
            <label className="block text-xs text-ink-faint">Prix de vente (FCFA) *
              <input name="price" type="number" min="0" step="1" required className={`${field} mt-1`} placeholder="25000" />
            </label>
            <label className="block text-xs text-ink-faint">Prix barré / promotion
              <input name="compareAtPrice" type="number" min="0" step="1" className={`${field} mt-1`} placeholder="30000" />
            </label>
            <label className="block text-xs text-ink-faint">Catégorie
              <select name="categoryId" className={`${field} mt-1`} defaultValue="">
                <option value="">Sans catégorie</option>
                {categories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}
              </select>
            </label>
            <label className="block text-xs text-ink-faint">Statut
              <select name="status" className={`${field} mt-1`} defaultValue="draft">
                <option value="draft">Brouillon (non visible)</option>
                <option value="active">Publier dans la boutique</option>
              </select>
            </label>
          </div>

          <label className="block text-xs text-ink-faint">Description
            <textarea name="description" rows={3} maxLength={4000} className={`${field} mt-1`} placeholder="Décris le modèle, sa matière, son style…" />
          </label>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="block text-xs text-ink-faint">Pointures disponibles
              <input name="sizes" className={`${field} mt-1`} placeholder="38, 39, 40, 41, 42" />
              <span className="mt-1 block text-[11px]">Sépare les pointures par des virgules.</span>
            </label>
            <label className="block text-xs text-ink-faint">Stock initial par pointure
              <input name="stock" type="number" min="0" step="1" defaultValue="1" className={`${field} mt-1`} />
            </label>
          </div>

          <div>
            <label className="block text-xs text-ink-faint">Photos du produit
              <input
                type="file"
                accept="image/*"
                multiple
                onChange={(e) => setSelectedFiles(Array.from(e.target.files ?? []))}
                className="mt-1 block w-full rounded-xl border border-paper-line bg-paper px-3 py-3 text-sm file:mr-3 file:rounded-full file:border-0 file:bg-ink file:px-3 file:py-2 file:text-xs file:font-semibold file:text-paper"
              />
            </label>
            <p className="mt-1 text-[11px] text-ink-faint">{selectedFiles.length ? `${selectedFiles.length} photo(s) sélectionnée(s)` : "Tu peux sélectionner plusieurs photos depuis ta galerie."} Les images seront optimisées et stockées sur Supabase.</p>
          </div>

          <div className="flex flex-wrap items-center gap-3 pt-1">
            <button type="submit" disabled={pending} className="rounded-pill bg-ink px-5 py-2.5 text-xs font-semibold text-paper disabled:opacity-50">
              {pending ? "Création en cours…" : "Créer le produit"}
            </button>
            <button type="button" onClick={() => { setOpen(false); setMessage(null); }} className="rounded-pill border border-paper-line px-4 py-2.5 text-xs">Annuler</button>
            {message && <span className={`text-xs ${message.ok ? "text-ok" : "text-danger"}`}>{message.text}</span>}
          </div>
        </form>
      )}
    </section>
  );
}
