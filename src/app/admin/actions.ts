"use server";

import { revalidatePath } from "next/cache";
import sharp from "sharp";
import { z } from "zod";
import { getAdmin } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import type { OrderStatus } from "@/types/db";

const IMAGE_BUCKET = "product-images";
const MAX_DIMENSION = 1400;
const WEBP_QUALITY = 82;
const IMAGE_CACHE_CONTROL = "604800";

const MAX_PHOTOS = 10;
const MAX_PHOTO_SIZE = 1024 * 1024;
const MAX_TOTAL_SIZE = 10 * 1024 * 1024;

export async function updateOrderStatus(orderId: string, status: OrderStatus) {
  const admin = await getAdmin();
  if (!admin) return { ok: false, error: "Non autorisé." };

  const db = createAdminClient();
  const { error } = await db.from("orders").update({ status }).eq("id", orderId);
  if (error) return { ok: false, error: error.message };

  revalidatePath(`/admin/orders/${orderId}`);
  revalidatePath("/admin/orders");
  return { ok: true };
}

export async function updateVariantStock(variantId: string, stock: number) {
  const admin = await getAdmin();
  if (!admin) return { ok: false, error: "Non autorisé." };

  const db = createAdminClient();
  const { error } = await db
    .from("product_variants")
    .update({ stock: Math.max(0, Math.floor(stock)) })
    .eq("id", variantId);

  if (error) return { ok: false, error: error.message };

  revalidatePath("/admin/products");
  return { ok: true };
}

export async function toggleProductStatus(productId: string, active: boolean) {
  const admin = await getAdmin();
  if (!admin) return { ok: false, error: "Non autorisé." };

  const db = createAdminClient();
  const { error } = await db
    .from("products")
    .update({ status: active ? "active" : "draft" })
    .eq("id", productId);

  if (error) return { ok: false, error: error.message };

  revalidatePath("/admin/products");
  return { ok: true };
}

const createProductSchema = z.object({
  name: z.string().trim().min(2).max(120),
  brand: z.string().trim().max(80).nullable(),
  price: z.number().int().nonnegative(),
  compareAtPrice: z.number().int().nonnegative().nullable(),
  description: z.string().trim().max(4000).nullable(),
  categoryId: z.string().uuid().nullable(),
  status: z.enum(["active", "draft"]),
  sizes: z.array(z.string().trim().min(1).max(12)).max(30),
  stock: z.number().int().nonnegative().max(100000),
});

function makeProductSlug(value: string) {
  const base = value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "") || "produit";

  return `${base}-${Date.now().toString(36)}`;
}

/* Création d'un produit depuis l'administration. */
export async function createProduct(formData: FormData) {
  const admin = await getAdmin();
  if (!admin) return { ok: false, error: "Non autorisé." };

  const rawSizes = String(formData.get("sizes") ?? "");

  const parsed = createProductSchema.safeParse({
    name: String(formData.get("name") ?? ""),
    brand: String(formData.get("brand") ?? "").trim() || null,
    price: Number(formData.get("price")),
    compareAtPrice:
      String(formData.get("compareAtPrice") ?? "").trim() === ""
        ? null
        : Number(formData.get("compareAtPrice")),
    description: String(formData.get("description") ?? "").trim() || null,
    categoryId: String(formData.get("categoryId") ?? "").trim() || null,
    status: String(formData.get("status") ?? "draft"),
    sizes: [
      ...new Set(
        rawSizes.split(",").map((v) => v.trim()).filter(Boolean)
      ),
    ],
    stock: Number(formData.get("stock") ?? 0),
  });

  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.issues[0]?.message ?? "Informations invalides.",
    };
  }

  const values = parsed.data;

  if (
    values.compareAtPrice !== null &&
    values.compareAtPrice <= values.price
  ) {
    return {
      ok: false,
      error: "Le prix barré doit être supérieur au prix de vente.",
    };
  }

  // Récupération et validation des photos
  const files = formData
    .getAll("images")
    .filter(
      (entry): entry is File =>
        entry instanceof File && entry.size > 0
    );

  if (files.length > MAX_PHOTOS) {
    return {
      ok: false,
      error: "Tu peux importer 10 photos maximum par produit.",
    };
  }

  const totalBytes = files.reduce((sum, file) => sum + file.size, 0);

  if (totalBytes > MAX_TOTAL_SIZE) {
    return {
      ok: false,
      error: "Le poids total des photos ne doit pas dépasser 10 Mo.",
    };
  }

  for (const file of files) {
    if (!file.type.startsWith("image/")) {
      return {
        ok: false,
        error: "Un des fichiers sélectionnés n'est pas une image.",
      };
    }

    if (file.size > MAX_PHOTO_SIZE) {
      return {
        ok: false,
        error: `La photo "${file.name}" dépasse la limite de 1 Mo.`,
      };
    }
  }

  const db = createAdminClient();
  const slug = makeProductSlug(values.name);

  const { data: product, error: productError } = await db
    .from("products")
    .insert({
      name: values.name,
      slug,
      brand: values.brand,
      price: values.price,
      compare_at_price: values.compareAtPrice,
      description: values.description,
      category_id: values.categoryId,
      status: values.status,
    })
    .select("id")
    .single();

  if (productError || !product) {
    return {
      ok: false,
      error: productError?.message ?? "Création du produit impossible.",
    };
  }

  // Enregistrement des pointures
  if (values.sizes.length) {
    const { error } = await db.from("product_variants").insert(
      values.sizes.map((size) => ({
        product_id: product.id,
        size,
        stock: values.stock,
      }))
    );

    if (error) {
      await db.from("products").delete().eq("id", product.id);

      return {
        ok: false,
        error: `Impossible d'enregistrer les pointures : ${error.message}`,
      };
    }
  }

  // Import des photos dans Supabase Storage
  if (files.length) {
    await ensureImageBucket(db);

    const imageRows: {
      product_id: string;
      url: string;
      position: number;
    }[] = [];

    const uploadedPaths: string[] = [];

    for (let index = 0; index < files.length; index++) {
      try {
        const input = Buffer.from(await files[index].arrayBuffer());

        const output = await sharp(input, {
          limitInputPixels: 25_000_000,
        })
          .rotate()
          .resize({
            width: MAX_DIMENSION,
            height: MAX_DIMENSION,
            fit: "inside",
            withoutEnlargement: true,
          })
          .webp({ quality: WEBP_QUALITY })
          .toBuffer();

        const path = `${slug}/${Date.now()}-${index}.webp`;

        const { error: uploadError } = await db.storage
          .from(IMAGE_BUCKET)
          .upload(path, output, {
            contentType: "image/webp",
            cacheControl: IMAGE_CACHE_CONTROL,
            upsert: false,
          });

        if (uploadError) {
          throw new Error(uploadError.message);
        }

        uploadedPaths.push(path);

        const { data: publicData } = db.storage
          .from(IMAGE_BUCKET)
          .getPublicUrl(path);

        imageRows.push({
          product_id: product.id,
          url: publicData.publicUrl,
          position: index,
        });
      } catch (error) {
        if (uploadedPaths.length) {
          await db.storage
            .from(IMAGE_BUCKET)
            .remove(uploadedPaths);
        }

        await db.from("products").delete().eq("id", product.id);

        return {
          ok: false,
          error:
            error instanceof Error
              ? error.message
              : "Import d'une photo impossible.",
        };
      }
    }

    // Enregistrement des références des photos en base
    const { error: imagesError } = await db
      .from("product_images")
      .insert(imageRows);

    if (imagesError) {
      await db.storage
        .from(IMAGE_BUCKET)
        .remove(uploadedPaths);

      await db.from("products").delete().eq("id", product.id);

      return {
        ok: false,
        error: imagesError.message,
      };
    }
  }

  revalidatePath("/admin/products");
  revalidatePath("/", "layout");

  return { ok: true };
}

const updateProductSchema = z.object({
  name: z.string().trim().min(2).max(120),
  price: z.number().int().nonnegative(),
  compareAtPrice: z.number().int().nonnegative().nullable(),
  description: z.string().trim().max(4000).nullable(),
});

/* Modification des informations essentielles d'un produit. */
export async function updateProduct(
  productId: string,
  input: {
    name: string;
    price: number;
    compareAtPrice: number | null;
    description: string | null;
  }
) {
  const admin = await getAdmin();
  if (!admin) return { ok: false, error: "Non autorisé." };

  const parsed = updateProductSchema.safeParse(input);

  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.issues[0]?.message ?? "Données invalides.",
    };
  }

  const { name, price, compareAtPrice, description } = parsed.data;

  if (compareAtPrice !== null && compareAtPrice <= price) {
    return {
      ok: false,
      error: "Le prix barré doit être supérieur au prix de vente.",
    };
  }

  const db = createAdminClient();

  const { error } = await db
    .from("products")
    .update({
      name,
      price,
      compare_at_price: compareAtPrice,
      description,
    })
    .eq("id", productId);

  if (error) return { ok: false, error: error.message };

  revalidatePath("/admin/products");
  revalidatePath("/", "layout");

  return { ok: true };
}

export async function addVariant(
  productId: string,
  size: string,
  stock: number
) {
  const admin = await getAdmin();
  if (!admin) return { ok: false, error: "Non autorisé." };

  const cleanSize = size.trim();

  if (!cleanSize) {
    return { ok: false, error: "Pointure requise." };
  }

  const db = createAdminClient();

  const { error } = await db.from("product_variants").insert({
    product_id: productId,
    size: cleanSize,
    stock: Math.max(0, Math.floor(stock)),
  });

  if (error) return { ok: false, error: error.message };

  revalidatePath("/admin/products");
  revalidatePath("/", "layout");

  return { ok: true };
}

async function ensureImageBucket(
  db: ReturnType<typeof createAdminClient>
) {
  const { data: buckets } = await db.storage.listBuckets();

  if (!buckets?.some((b) => b.name === IMAGE_BUCKET)) {
    await db.storage
      .createBucket(IMAGE_BUCKET, {
        public: true,
        fileSizeLimit: "10MB",
        allowedMimeTypes: ["image/*"],
      })
      .catch(() => {});
  }
}

/* Ajout d'une image produit à partir d'une URL externe. */
export async function addProductImageFromUrl(
  productId: string,
  slug: string,
  imageUrl: string
) {
  const admin = await getAdmin();
  if (!admin) return { ok: false, error: "Non autorisé." };

  const db = createAdminClient();

  // Vérification du nombre actuel de photos
  const { count, error: countError } = await db
    .from("product_images")
    .select("*", { count: "exact", head: true })
    .eq("product_id", productId);

  if (countError) {
    return { ok: false, error: countError.message };
  }

  if ((count ?? 0) >= MAX_PHOTOS) {
    return {
      ok: false,
      error: "Ce produit possède déjà 10 photos maximum.",
    };
  }

  let parsedUrl: URL;

  try {
    parsedUrl = new URL(imageUrl);

    if (
      parsedUrl.protocol !== "https:" &&
      parsedUrl.protocol !== "http:"
    ) {
      throw new Error("bad protocol");
    }
  } catch {
    return { ok: false, error: "URL d'image invalide." };
  }

  let buf: Buffer;

  try {
    const res = await fetch(parsedUrl.toString(), {
      headers: {
        "User-Agent": "Mozilla/5.0",
        Accept: "image/*,*/*;q=0.8",
      },
    });

    if (!res.ok) {
      return {
        ok: false,
        error: `Téléchargement impossible (${res.status}).`,
      };
    }

    buf = Buffer.from(await res.arrayBuffer());

    if (buf.length < 500) {
      return {
        ok: false,
        error: "Fichier téléchargé trop petit pour être une image.",
      };
    }
  } catch {
    return {
      ok: false,
      error: "Impossible de joindre cette URL.",
    };
  }

  let outBuf: Buffer;

  try {
    outBuf = await sharp(buf)
      .resize({
        width: MAX_DIMENSION,
        height: MAX_DIMENSION,
        fit: "inside",
        withoutEnlargement: true,
      })
      .webp({ quality: WEBP_QUALITY })
      .toBuffer();
  } catch {
    return {
      ok: false,
      error: "Fichier invalide : ce n'est pas une image exploitable.",
    };
  }

  await ensureImageBucket(db);

  const path = `${slug}/admin-${Date.now()}.webp`;

  const { error: uploadErr } = await db.storage
    .from(IMAGE_BUCKET)
    .upload(path, outBuf, {
      contentType: "image/webp",
      cacheControl: IMAGE_CACHE_CONTROL,
      upsert: false,
    });

  if (uploadErr) {
    return { ok: false, error: uploadErr.message };
  }

  const { data: pub } = db.storage
    .from(IMAGE_BUCKET)
    .getPublicUrl(path);

  const { error: insertErr } = await db.from("product_images").insert({
    product_id: productId,
    url: pub.publicUrl,
    position: count ?? 0,
  });

  if (insertErr) {
    await db.storage.from(IMAGE_BUCKET).remove([path]);
    return { ok: false, error: insertErr.message };
  }

  revalidatePath("/admin/products");
  revalidatePath("/", "layout");

  return { ok: true, url: pub.publicUrl };
}

/* Suppression de la référence d'une image dans la fiche produit. */
export async function deleteProductImage(imageId: string) {
  const admin = await getAdmin();
  if (!admin) return { ok: false, error: "Non autorisé." };

  const db = createAdminClient();

  const { error } = await db
    .from("product_images")
    .delete()
    .eq("id", imageId);

  if (error) return { ok: false, error: error.message };

  revalidatePath("/admin/products");
  revalidatePath("/", "layout");

  return { ok: true };
}