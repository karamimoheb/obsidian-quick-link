import { serve } from "https://deno.land/std@0.192.0/http/server.ts";
import { supabase } from "../../../src/utils/db.ts";
import { checkRateLimit } from "../../../src/utils/rateLimit.ts";
import { successResponse, errorResponse } from "../../../src/utils/response.ts";

serve(async (req: Request) => {
  try {
    const url = new URL(req.url);
    const path = url.pathname;
    const method = req.method;

    // Extract IP for rate limiting
    const ip = req.headers.get("x-forwarded-for") || "unknown";

    if (path === "/health" && method === "GET") {
      return successResponse({ status: "ok", timestamp: new Date().toISOString() });
    }

    const isAllowed = await checkRateLimit(ip);
    if (!isAllowed) {
      return errorResponse("Too Many Requests", 429);
    }

    // POST /publish
    if (path === "/publish" && method === "POST") {
      const contentType = req.headers.get("content-type") || "";
      let content = "";
      let isPublic = true;
      let imageUrl = null;
      let expiresAt = new Date();
      expiresAt.setDate(expiresAt.getDate() + 30); // Default 30 days

      if (contentType.includes("multipart/form-data")) {
        const formData = await req.formData();
        content = formData.get("content")?.toString() || "";
        const file = formData.get("image") as File | null;
        
        if (file) {
          const allowedTypes = ["image/jpeg", "image/png", "image/webp"];
          if (!allowedTypes.includes(file.type)) {
            return errorResponse("Invalid file type", 400);
          }

          const fileExt = file.name.split(".").pop();
          const fileName = `${crypto.randomUUID()}.${fileExt}`;
          
          const { error: uploadError } = await supabase.storage
            .from("images")
            .upload(fileName, file, { contentType: file.type });

          if (uploadError) throw new Error("Image upload failed");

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

      if (!content) return errorResponse("Content is required", 400);

      const { data, error } = await supabase
        .from("posts")
        .insert({
          content,
          image_url: imageUrl,
          is_public: isPublic,
          expires_at: expiresAt.toISOString(),
          ip_address: ip
        })
        .select()
        .single();

      if (error) throw error;
      return successResponse(data, 201);
    }

    // GET /posts/:id
    if (path.startsWith("/posts/") && method === "GET") {
      const id = path.split("/").pop();
      if (!id) return errorResponse("ID required", 400);

      const { data, error } = await supabase
        .from("posts")
        .select("*")
        .eq("id", id)
        .single();

      if (error || !data) return errorResponse("Not found", 404);
      return successResponse(data);
    }

    // DELETE /posts/:id
    if (path.startsWith("/posts/") && method === "DELETE") {
      const secretToken = req.headers.get("authorization");
      if (secretToken !== `Bearer ${Deno.env.get("SECRET_PUBLISH_TOKEN")}`) {
        return errorResponse("Unauthorized", 401);
      }

      const id = path.split("/").pop();
      if (!id) return errorResponse("ID required", 400);

      // Fetch to optionally delete image from storage
      const { data: post } = await supabase.from("posts").select("image_url").eq("id", id).single();
      
      const { error } = await supabase.from("posts").delete().eq("id", id);
      if (error) throw error;

      if (post?.image_url) {
        const fileName = post.image_url.split("/").pop();
        if (fileName) {
          await supabase.storage.from("images").remove([fileName]);
        }
      }

      return successResponse({ deleted: true });
    }

    return errorResponse("Not Found", 404);
  } catch (error: any) {
    console.error("Server Error:", error);
    return errorResponse("Internal Server Error", 500);
  }
});
