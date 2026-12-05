/// <reference types="astro/client" />

declare namespace App {
    interface Locals {
        /** The signed-in user, set by the middleware; null when signed out. */
        user: import("../../src/auth/users").User | null;
    }
}
