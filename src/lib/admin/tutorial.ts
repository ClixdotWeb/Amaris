/**
 * The admin tutorial video (Admin → Help → Tutorial). The MP4 lives on Cloudinary (amaris/site/tutorial), not in the
 * repo. A new recording = upload it under a new public id (…-v2) and change TUTORIAL_VIDEO_ID and the chapter times.
 */
const CLOUD = process.env.NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME || "slzv1rui";
export const TUTORIAL_VIDEO_ID = "amaris/site/tutorial/admin-tutorial-v1";

export const tutorialVideoUrl = `https://res.cloudinary.com/${CLOUD}/video/upload/${TUTORIAL_VIDEO_ID}.mp4`;
/** A still from the video's title card, made by Cloudinary from the video itself. */
export const tutorialPosterUrl = `https://res.cloudinary.com/${CLOUD}/video/upload/so_2,w_1280/${TUTORIAL_VIDEO_ID}.jpg`;

export type TutorialChapter = { n?: number; title: string; start: number; summary: string };

/** Start times in seconds, matching the chapter cards in the video. */
export const tutorialChapters: TutorialChapter[] = [
  { title: "Welcome", start: 0, summary: "What the video covers" },
  { n: 1, title: "Signing in", start: 13.4, summary: "The sign-in page and staying safe" },
  { n: 2, title: "The dashboard", start: 39.7, summary: "Today at a glance, the menu and search" },
  { n: 3, title: "Orders", start: 95.8, summary: "Finding an order and what each status means" },
  { n: 4, title: "Inside an order", start: 144.1, summary: "Items, customer, messages, status and notes" },
  { n: 5, title: "Dispatching orders", start: 207.3, summary: "Packing, the India Post number, delivery updates" },
  { n: 6, title: "Stitching", start: 253.3, summary: "The workshop queue" },
  { n: 7, title: "Customers", start: 273.6, summary: "Finding a customer and their orders" },
  { n: 8, title: "Products", start: 291.1, summary: "Show or hide, add a new product, edit a product" },
  { n: 9, title: "Inventory", start: 386.7, summary: "Adding new stock" },
  { n: 10, title: "Categories, collections and sizes", start: 403.3, summary: "Shop sections, collections, size guide" },
  { n: 11, title: "Coupons", start: 432.3, summary: "Making a discount code" },
  { n: 12, title: "The homepage", start: 453.8, summary: "Slides, messages and tiles" },
  { n: 13, title: "Reviews", start: 473.6, summary: "Approving reviews" },
  { n: 14, title: "Reports and activity", start: 488.1, summary: "Sales reports and who changed what" },
  { n: 15, title: "Shop settings", start: 510.7, summary: "Stitching charge, shipping, cash on delivery" },
  { n: 16, title: "Notifications and admins", start: 547.7, summary: "Shop alerts, passwords, adding staff" },
  { title: "Daily routine", start: 587.8, summary: "A simple checklist for every day" },
];
