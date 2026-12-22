import { z } from "zod";

export const diet = z.enum(["veg", "jain", "eggetarian", "nonveg"]);

export const profileInput = z.object({
  name: z.string().max(100).optional(),
  address: z.string().max(300).optional(),
  city: z.string().optional(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
  diet: diet.optional(),
  allergens: z.array(z.string().max(40)).max(20).optional(),
  budget: z.number().int().positive().max(100000).optional(),
});

export const signupInput = profileInput.extend({
  email: z.string().email(),
  password: z.string().min(8).max(200),
  city: z.string(),
});

export const loginInput = z.object({ email: z.string().email(), password: z.string() });

// what the graders send to /api/eval/token
export const evalTokenInput = z.object({
  diet: diet.default("nonveg"),
  allergens: z.array(z.string()).default([]),
  city: z.string().default("Bengaluru"),
  budget: z.number().positive().default(500),
  address: z.string().optional(),
});

export const searchInput = {
  query: z.string().max(100).optional().describe("Free text: dish, restaurant or cuisine words, e.g. 'paneer', 'biryani'"),
  cuisine: z.string().optional().describe("e.g. North Indian, South Indian, Chinese, Biryani, Street Food, Healthy, Seafood, Desserts"),
  city: z.string().optional().describe("Defaults to the user's city"),
  veg_only: z.boolean().optional(),
  max_price: z.number().positive().optional().describe("Max price of a single dish in rupees"),
  min_rating: z.number().min(0).max(5).optional(),
  max_eta_minutes: z.number().positive().optional().describe("Delivery ETA limit (prep time + travel)"),
  min_spice: z.number().int().min(0).max(5).optional(),
  max_spice: z.number().int().min(0).max(5).optional(),
  include_closed: z.boolean().optional(),
  limit: z.number().int().min(1).max(30).optional(),
};
export const searchQuery = z.object(searchInput);
