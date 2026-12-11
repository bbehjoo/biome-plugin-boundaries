<script setup lang="ts">
import { total } from "../features/cart/total"; // !! app -> features
const t = total();
</script>
<template><b>{{ t }}</b></template>
