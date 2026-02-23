import { serve } from "https://deno.land/std@0.192.0/http/server.ts";
import { supabase } from "../../../src/utils/db.ts";
import { checkRateLimit } from "../../../src/utils/rateLimit.ts";
import { successResponse, errorResponse } from "../../../src/utils/response.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
};

function withCors(res: Response) {
  const headers = new Headers(res.headers);
  Object.entries(corsHeaders).forEach(([k, v]) => headers.set(k, v));
  return new Response(res.body, { status: res.status, headers });
}

serve(async (req: Request) => {
  try {
    if (req.method === "OPTIONS") {
      return new Response("ok", { headers: corsHeaders });
    }

    const url = new URL(req.url);
    const method = req.method;

    // Remove function name prefix (/api)
    let path = url.pathname.replace(/^\/api/, "");
    if (path === "") path = "/";

    // Extract IP safely
    const forwarded = req.headers.get("x-forwarded-for");
    const ip = forwarded ? forwarded.split(",")[0].trim() : "unknown";

    // Health Check
    if (path === "/health" && method === "GET") {
      return withCors(
        successResponse({ status: "ok", timestamp: new Date().toISOString() })
      );
    }

    // Rate Limit (skip for health)
    const isAllowed = await checkRateLimit(ip);
    if (!isAllowed) {
      return withCors(errorResponse("Too Many Requests", 429));
    }

    // POST /publish
    if (path === "/publish" && method === "POST") {
      const contentType = req.headers.get("content-type") || "";
      let content = "";
      let isPublic = true;
      let imageUrl: string | null = null;
      let expiresAt = new Date();
      expiresAt.setDate(expiresAt.getDate() + 30);

      if (contentType.includes("multipart/form-data")) {
        const formData = await req.formData();
        content = formData.get("content")?.toString() || "";
        const file = formData.get("image") as File | null;

        if (file) {
          const allowedTypes = ["image/jpeg", "image/png", "image/webp"];
          if (!allowedTypes.includes(file.type)) {
            return withCors(errorResponse("Invalid file type", 400));
          }

          const fileExt = file.name.split(".").pop();
          const fileName = `${crypto.randomUUID()}.${fileExt}`;

          const { error: uploadError } = await supabase.storage
            .from("images")
            .upload(fileName, file, { contentType: file.type });

          if (uploadError) {
            console.error(uploadError);
            return withCors(errorResponse("Image upload failed", 500));
          }

          const { data: publicUrlData } = supabase.storage
            .from("images")
            .getPublicUrl(fileName);

          imageUrl = publicUrlData.publicUrl;
        }
      } else {
        const body = await req.json();
        content = body.content;
        isPublic = body.is_public ?? true;
        if (body.expires_at) {
          expiresAt = new Date(body.expires_at);
        }
      }

      if (!content) {
        return withCors(errorResponse("Content is required", 400));
      }

      const { data, error } = await supabase
        .from("posts")
        .insert({
          content,
          image_url: imageUrl,
          is_public: isPublic,
          expires_at: expiresAt.toISOString(),
          ip_address: ip,
        })
        .select()
        .single();

      if (error) {
        console.error(error);
        return withCors(errorResponse("Database insert failed", 500));
      }

      return withCors(successResponse(data, 201));
    }

    // GET /posts/:id
    if (path.startsWith("/posts/") && method === "GET") {
      const id = path.split("/").pop();
      if (!id) {
        return withCors(errorResponse("ID required", 400));
      }

      const { data, error } = await supabase
        .from("posts")
        .select("*")
        .eq("id", id)
        .single();

      if (error || !data) {
        return withCors(errorResponse("Not found", 404));
      }

      return withCors(successResponse(data));
    }

    // DELETE /posts/:id
    if (path.startsWith("/posts/") && method === "DELETE") {
      const authHeader = req.headers.get("authorization");
      const expected = `Bearer ${Deno.env.get("SECRET_PUBLISH_TOKEN")}`;

      if (authHeader !== expected) {
        return withCors(errorResponse("Unauthorized", 401));
      }

      const id = path.split("/").pop();
      if (!id) {
        return withCors(errorResponse("ID required", 400));
      }

      const { data: post } = await supabase
        .from("posts")
        .select("image_url")
        .eq("id", id)
        .single();

      const { error } = await supabase
        .from("posts")
        .delete()
        .eq("id", id);

      if (error) {
        console.error(error);
        return withCors(errorResponse("Delete failed", 500));
      }

      if (post?.image_url) {
        const fileName = post.image_url.split("/").pop();
        if (fileName) {
          await supabase.storage.from("images").remove([fileName]);
        }
      }

      return withCors(successResponse({ deleted: true }));
    }

    return withCors(errorResponse("Not Found", 404));
  } catch (err) {
    console.error("Server Error:", err);
    return withCors(errorResponse("Internal Server Error", 500));
  }
});
